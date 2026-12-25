using Regency.Protocol;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using Regency.Agent.Core.Identity;

namespace Regency.Agent.Core.Channel;

/// <summary>One call waiting on the person at the machine.</summary>
public sealed record ApprovalPrompt(
    string Tool,
    JsonElement Args,
    TimeSpan Window,
    CancellationToken Cancellation = default);

/// <summary>What the tray shows. The server decides whether a device is online; this is local.</summary>
public enum ChannelState
{
    Disconnected,
    Connecting,
    Connected,
    /// <summary>The server refused this device: it was revoked, or it is no longer active.</summary>
    Unpaired,
}

/// <summary>How a connection attempt ended when it ended without an error.</summary>
internal enum ConnectionOutcome
{
    Closed,
    Refused,

    /// <summary>
    /// The device exists but nobody has approved it in the dashboard yet. This is not a refusal:
    /// the answer is to keep asking, slowly, until someone approves it or revokes it.
    /// </summary>
    AwaitingApproval,
}

/// <summary>
/// The outbound WebSocket the server reaches the machine through.
///
/// The agent dials out, so no port is ever opened on the person's machine. The first thing that
/// happens on every connection, and on every reconnect, is the nonce challenge: the server sends a
/// random value, the agent signs it with its Ed25519 key, and only a valid signature earns an
/// auth_ok. Nothing else is sent before that.
/// </summary>
public sealed class AgentChannelClient : IAsyncDisposable
{
    private const int ProtocolVersion = 1;

    /// <summary>How long the local prompt stays open. The device owns this, not the server.</summary>
    /// <summary>
    /// How long the person at the machine has to answer. The plan fixes sixty seconds, and the
    /// server's deadline is built to cover this window plus the longest program the catalogue
    /// allows, so a window never outlives its caller.
    /// </summary>
    private const int APPROVAL_WINDOW_SECONDS = 60;
    /// <summary>
    /// How often a machine waiting for dashboard approval asks again. Slow on purpose: the
    /// approval may come minutes or hours later, and the server does not need the traffic.
    /// </summary>
    private static readonly TimeSpan AwaitingApprovalInterval = TimeSpan.FromSeconds(30);

    /// <summary>
    /// The largest message this agent will assemble. The server sends a bounded frame, so a message
    /// that passes this is not a result: it is a peer that will not stop, and the socket goes.
    /// </summary>
    private const int MaxMessageBytes = 8 * 1024 * 1024;

    private static readonly TimeSpan[] Backoff =
    [
        TimeSpan.FromSeconds(2),
        TimeSpan.FromSeconds(5),
        TimeSpan.FromSeconds(10),
        TimeSpan.FromSeconds(30),
        TimeSpan.FromSeconds(60),
    ];

    private readonly Uri _endpoint;
    private readonly string _deviceId;
    private readonly DeviceKey _key;
    private readonly string _agentVersion;
    private readonly TimeSpan _heartbeatInterval;
    private readonly Action<ChannelState, string> _onState;
    private readonly Tools.ToolDispatcher? _dispatcher;
    private ClientWebSocket? _socket;

    /// <summary>
    /// Calls running right now, by request id. The server sends `cancel` when the client stopped
    /// waiting or the deadline passed; without this map the call would keep running and, once
    /// writes exist, keep changing the machine for a client that has gone.
    /// </summary>
    private sealed record Call(CancellationTokenSource Source, TaskCompletionSource Finished);
    private readonly System.Collections.Concurrent.ConcurrentDictionary<string, Call> _inflight = new();
    private bool _revoked;

    /// <summary>
    /// One send at a time. A heartbeat and a response can be produced at the same instant, and
    /// ClientWebSocket does not allow two concurrent sends on one socket: the second throws and
    /// takes the connection with it.
    /// </summary>
    private readonly SemaphoreSlim _sendLock = new(1, 1);

    /// <summary>
    /// Asks the person at the machine to allow one call, and returns true only when they said yes.
    /// Null means this agent cannot ask, and every call that changes the machine is refused.
    /// </summary>
    private readonly Func<ApprovalPrompt, Task<bool>>? _onApproval;

    /// <summary>
    /// Whether a person could answer a window right now. Null means "assume they can", so a caller
    /// that has not thought about locked sessions is not forced to.
    /// </summary>
    private readonly Func<bool>? _canPrompt;

    public AgentChannelClient(
        Uri endpoint,
        string deviceId,
        DeviceKey key,
        string agentVersion,
        TimeSpan heartbeatInterval,
        Action<ChannelState, string> onState,
        Tools.ToolDispatcher? dispatcher = null,
        Func<ApprovalPrompt, Task<bool>>? onApproval = null,
        Func<bool>? canPrompt = null)
    {
        _endpoint = ServerEndpoint.Validate(endpoint ?? throw new ArgumentNullException(nameof(endpoint)));
        _deviceId = deviceId ?? throw new ArgumentNullException(nameof(deviceId));
        _key = key ?? throw new ArgumentNullException(nameof(key));
        _agentVersion = agentVersion;
        _heartbeatInterval = heartbeatInterval;
        _onState = onState ?? throw new ArgumentNullException(nameof(onState));
        _dispatcher = dispatcher;
        _onApproval = onApproval;
        _canPrompt = canPrompt;
    }

    /// <summary>
    /// Connect and stay connected until cancelled. A drop is retried with backoff: a machine that
    /// was asleep, or a server that restarted, should come back on its own.
    /// </summary>
    public async Task RunAsync(CancellationToken cancellationToken)
    {
        var attempt = 0;

        while (!cancellationToken.IsCancellationRequested)
        {
            try
            {
                _onState(ChannelState.Connecting, "Connecting");
                var outcome = await ConnectOnceAsync(cancellationToken).ConfigureAwait(false);
                if (outcome == ConnectionOutcome.AwaitingApproval)
                {
                    // Second machine on the account, waiting to be approved. Retrying on the
                    // ordinary backoff would give up within a minute; this keeps asking at a
                    // steady, slow rate and says what it is waiting for.
                    _onState(ChannelState.Disconnected, "Waiting for approval in the dashboard");

                    try
                    {
                        await Task.Delay(AwaitingApprovalInterval, cancellationToken).ConfigureAwait(false);
                    }
                    catch (OperationCanceledException)
                    {
                        break;
                    }

                    attempt = 0;
                    continue;
                }

                if (outcome == ConnectionOutcome.Refused)
                {
                    // The server said no: this device is revoked, or no longer active. Retrying
                    // forever leaves the tray flickering between Connecting and Offline and never
                    // fixes itself. Stop, say so, and let the person link again.
                    _onState(ChannelState.Unpaired, "This PC is no longer linked");
                    return;
                }
                attempt = 0;
            }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
            {
                break;
            }
            catch (Exception error) when (error is WebSocketException or HttpRequestException or IOException or JsonException)
            {
                _onState(ChannelState.Disconnected, "Offline");
            }

            if (cancellationToken.IsCancellationRequested)
            {
                break;
            }

            var wait = Backoff[Math.Min(attempt, Backoff.Length - 1)];
            attempt++;
            try
            {
                await Task.Delay(wait, cancellationToken).ConfigureAwait(false);
            }
            catch (OperationCanceledException)
            {
                break;
            }
        }

        _onState(ChannelState.Disconnected, "Offline");
    }

    public async ValueTask DisposeAsync()
    {
        if (_socket is null)
        {
            return;
        }
        try
        {
            if (_socket.State == WebSocketState.Open)
            {
                await _socket.CloseAsync(WebSocketCloseStatus.NormalClosure, "shutting down", CancellationToken.None).ConfigureAwait(false);
            }
        }
        catch (WebSocketException)
        {
            // Already gone.
        }
        _socket.Dispose();
        _socket = null;
    }

    private async Task<ConnectionOutcome> ConnectOnceAsync(CancellationToken cancellationToken)
    {
        using var socket = new ClientWebSocket();
        _socket = socket;

        // One token per connection, not one for the whole run. A socket that dies ends the calls
        // that were riding on it: the server has already rejected them and told its caller the
        // outcome is unknown, so a window still open on this machine, or a call that starts
        // because someone clicked yes a second later, would be changing a machine for nobody.
        using var connection = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        var connectionToken = connection.Token;

        await socket.ConnectAsync(ToWebSocketUri(_endpoint), connectionToken).ConfigureAwait(false);

        var buffer = new byte[16 * 1024];
        var received = new List<byte>(1024);

        using var heartbeatTimer = new PeriodicTimer(_heartbeatInterval);
        var heartbeatTask = Task.Run(async () =>
        {
            try
            {
                while (await heartbeatTimer.WaitForNextTickAsync(connectionToken).ConfigureAwait(false))
                {
                    await SendAsync(socket, "heartbeat", new { seq = 0 }, connectionToken).ConfigureAwait(false);
                }
            }
            catch (OperationCanceledException)
            {
                // Shutting down.
            }
            catch (WebSocketException)
            {
                // The socket died; the receive loop notices and reconnects.
            }
        }, connectionToken);

        try
        {
            while (socket.State == WebSocketState.Open && !connectionToken.IsCancellationRequested)
            {
                received.Clear();
                WebSocketReceiveResult result;
                do
                {
                    result = await socket.ReceiveAsync(new ArraySegment<byte>(buffer), connectionToken).ConfigureAwait(false);
                    if (result.MessageType == WebSocketMessageType.Close)
                    {
                        return Classify(socket.CloseStatus);
                    }
                    received.AddRange(buffer.AsSpan(0, result.Count).ToArray());

                    if (received.Count > MaxMessageBytes)
                    {
                        throw new WebSocketException("message larger than the agent will assemble");
                    }
                }
                while (!result.EndOfMessage);

                await HandleMessageAsync(socket, received.ToArray(), connectionToken).ConfigureAwait(false);
                if (_revoked) return ConnectionOutcome.Refused;
            }
        }
        finally
        {
            // Before anything else: everything this connection started stops here. This is the
            // "a dropped channel fails closed" rule, applied on the device and not only on the
            // server.
            connection.Cancel();

            heartbeatTimer.Dispose();
            await Task.WhenAny(heartbeatTask, Task.Delay(TimeSpan.FromSeconds(1), CancellationToken.None)).ConfigureAwait(false);
            _socket = null;
        }

        return ConnectionOutcome.Closed;
    }

    /// <summary>
    /// What a close code means. 4401 (authentication failed) and 4403 (revoked) both mean "do not
    /// come back with this identity"; 4402 means the device is real but still waiting for someone
    /// to approve it, which is a reason to keep asking rather than to stop.
    /// </summary>
    private static ConnectionOutcome Classify(WebSocketCloseStatus? status) =>
        (status is { } code ? (int)code : 0) switch
        {
            4402 => ConnectionOutcome.AwaitingApproval,
            4401 or 4403 => ConnectionOutcome.Refused,
            _ => ConnectionOutcome.Closed,
        };

    private async Task HandleMessageAsync(ClientWebSocket socket, byte[] message, CancellationToken cancellationToken)
    {
        using var document = JsonDocument.Parse(message);
        var root = document.RootElement;
        if (!root.TryGetProperty("type", out var typeElement))
        {
            return;
        }

        switch (typeElement.GetString())
        {
            case "challenge":
            {
                var nonce = root.GetProperty("payload").GetProperty("nonce").GetString()
                    ?? throw new JsonException("challenge without a nonce");
                // Sign exactly the bytes the server sent as the nonce string.
                var signature = _key.Sign(Encoding.UTF8.GetBytes(nonce));
                await SendAsync(
                    socket,
                    "auth",
                    new { device_id = _deviceId, signature = Convert.ToBase64String(signature) },
                    cancellationToken).ConfigureAwait(false);
                break;
            }

            case "auth_ok":
            {
                await SendAsync(
                    socket,
                    "hello",
                    new
                    {
                        host = Environment.MachineName,
                        os = Environment.OSVersion.VersionString,
                        arch = System.Runtime.InteropServices.RuntimeInformation.OSArchitecture.ToString(),
                        agent_version = _agentVersion,
                        capabilities = Array.Empty<string>(),
                    },
                    cancellationToken).ConfigureAwait(false);
                _onState(ChannelState.Connected, "Connected");
                break;
            }

            case "heartbeat":
            {
                await SendAsync(socket, "heartbeat", new { seq = 0 }, cancellationToken).ConfigureAwait(false);
                break;
            }

            case "request":
            {
                // Off the receive loop on purpose. A call that needs approval keeps this method
                // busy for as long as the person takes, and a loop parked there cannot read the
                // cancel that arrives when the caller gives up. The element is cloned because the
                // document it came from is disposed at the end of this iteration.
                var request = root.Clone();
                var id = request.GetProperty("id").GetString();
                if (string.IsNullOrEmpty(id)) return;
                // Register on the receive loop. A cancel can be the next frame, before
                // the worker has had any opportunity to run.
                var call = new Call(CancellationTokenSource.CreateLinkedTokenSource(cancellationToken),
                    new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously));
                if (!_inflight.TryAdd(id, call))
                {
                    call.Source.Dispose();
                    return;
                }
                _ = Task.Run(async () =>
                {
                    try
                    {
                        if (!call.Source.IsCancellationRequested)
                            await HandleRequestAsync(socket, request, call.Source, cancellationToken).ConfigureAwait(false);
                    }
                    catch (Exception error)
                    {
                        System.Diagnostics.Debug.WriteLine($"request failed: {error}");
                    }
                    finally
                    {
                        _inflight.TryRemove(id, out _);
                        call.Source.Dispose();
                        call.Finished.TrySetResult();
                    }
                }, CancellationToken.None);
                break;
            }

            case "cancel":
            {
                var cancelId = root.TryGetProperty("payload", out var cancelPayload)
                    && cancelPayload.TryGetProperty("request_id", out var cancelIdElement)
                    ? cancelIdElement.GetString()
                    : null;

                if (cancelId is not null && _inflight.TryGetValue(cancelId, out var source))
                {
                    Cancel(source.Source);
                }

                break;
            }

            case StopMessages.Pause:
            case StopMessages.Revoke:
            {
                _revoked = typeElement.GetString() == StopMessages.Revoke;
                var calls = _inflight.Values.ToArray();
                foreach (var call in calls) Cancel(call.Source);
                await Task.WhenAll(calls.Select(call => call.Finished.Task)).WaitAsync(cancellationToken).ConfigureAwait(false);
                var id = root.GetProperty("id").GetString() ?? throw new JsonException("missing stop id");
                await SendAsync(socket, StopMessages.Acknowledged, new { }, id, cancellationToken).ConfigureAwait(false);
                break;
            }

            default:
                break;
        }
    }

    /// <summary>
    /// Cancels one in-flight call. A source can be disposed between being read out of the
    /// dictionary and being cancelled here, and a cancel that throws is worse than a cancel that
    /// finds nothing left to do.
    /// </summary>
    private static void Cancel(CancellationTokenSource source)
    {
        try
        {
            source.Cancel();
        }
        catch (ObjectDisposedException)
        {
        }
    }

    /// <summary>
    /// One tool call from the server.
    ///
    /// The response reuses the request's envelope id: that id is the correlation the server keeps
    /// in its pending map, and an approval is bound to it too. Answering with a fresh id would
    /// leave the caller waiting until its timeout.
    /// </summary>
    private async Task HandleRequestAsync(ClientWebSocket socket, JsonElement root, CancellationTokenSource callCancellation, CancellationToken cancellationToken)
    {
        var requestId = root.TryGetProperty("id", out var idElement) ? idElement.GetString() : null;

        if (string.IsNullOrEmpty(requestId) || !root.TryGetProperty("payload", out var payload))
        {
            return;
        }

        var tool = payload.TryGetProperty("tool", out var toolElement) ? toolElement.GetString() ?? string.Empty : string.Empty;
        var args = payload.TryGetProperty("args", out var argsElement) ? argsElement : default;
        var actionId = payload.TryGetProperty("action_id", out var actionElement) ? actionElement.GetString() ?? string.Empty : string.Empty;

        var started = System.Diagnostics.Stopwatch.StartNew();


        if (_dispatcher is null)
        {
            await SendResponseAsync(
                socket,
                requestId,
                new { ok = false, error = new { code = "E_NOT_IMPLEMENTED", message = "This agent has no tool dispatcher." }, elapsed_ms = 0L },
                cancellationToken).ConfigureAwait(false);
            return;
        }

        // A call that changes the machine is shown to the person sitting at it before anything
        // runs. The server cannot produce this: an approval exists only because someone clicked
        // on this PC, which is the whole reason it is worth anything.
        string? approvalId = null;
        Tools.ApprovalToken? approvalToken = null;

        if (NeedsApproval(tool))
        {
            // A plain create inside the allowed roots runs without a window: it cannot replace
            // anything that is already there. Everything else still asks.
            var autoApproved = ApprovalPolicy.AutoApproves(tool, args);

            // A window is an approval only if somebody can see it. A locked session, or one with no
            // desktop at all, would leave the prompt invisible until it expired and tell the caller
            // nothing, so it is refused with its own code instead of being opened.
            if (!autoApproved && _onApproval is not null && _canPrompt is not null && !_canPrompt())
            {
                await SendResponseAsync(
                    socket,
                    requestId,
                    new
                    {
                        ok = false,
                        error = new
                        {
                            code = "E_NO_INTERACTIVE_SESSION",
                            message = "Nobody is signed in at this machine, so no approval can be shown.",
                        },
                        elapsed_ms = started.ElapsedMilliseconds,
                    },
                    cancellationToken).ConfigureAwait(false);
                return;
            }

            if (_onApproval is null)
            {
                await SendResponseAsync(
                    socket,
                    requestId,
                    new
                    {
                        ok = false,
                        error = new { code = "E_APPROVAL_REQUIRED", message = "This machine cannot ask for approval." },
                        elapsed_ms = started.ElapsedMilliseconds,
                    },
                    cancellationToken).ConfigureAwait(false);
                return;
            }

            // One expiry, fixed before the person is asked, so the window the server was told
            // about and the window the token enforces are the same window.
            var expiresAt = DateTimeOffset.UtcNow.AddSeconds(APPROVAL_WINDOW_SECONDS);

            await SendAsync(
                socket,
                "approval_pending",
                new
                {
                    request_id = requestId,
                    action_id = actionId,
                    expires_at = expiresAt.ToString("O", System.Globalization.CultureInfo.InvariantCulture),
                },
                cancellationToken).ConfigureAwait(false);

            var approved = autoApproved;

            try
            {
                if (!autoApproved)
                {
                    approved = await _onApproval(
                            new ApprovalPrompt(tool, args, TimeSpan.FromSeconds(APPROVAL_WINDOW_SECONDS), callCancellation.Token))
                        .WaitAsync(callCancellation.Token)
                        .ConfigureAwait(false);
                }
            }
            catch (OperationCanceledException)
            {
                // The caller gave up while the window was open. Say so, and run nothing: the
                // approval token below is never created.

                await SendResponseAsync(
                    socket,
                    requestId,
                    new
                    {
                        ok = false,
                        error = new { code = "E_CANCELLED", message = "The call was cancelled while it waited for approval." },
                        elapsed_ms = started.ElapsedMilliseconds,
                    },
                    CancellationToken.None).ConfigureAwait(false);
                return;
            }
            catch (Exception error)
            {
                System.Diagnostics.Debug.WriteLine($"approval prompt failed: {error}");
            }

            if (!approved)
            {
                await SendAsync(
                    socket,
                    "approval_result",
                    new { request_id = requestId, action_id = actionId, decision = "denied" },
                    cancellationToken).ConfigureAwait(false);

                await SendResponseAsync(
                    socket,
                    requestId,
                    new
                    {
                        ok = false,
                        error = new { code = "E_APPROVAL_DENIED", message = "The person at this machine did not allow the call." },
                        elapsed_ms = started.ElapsedMilliseconds,
                    },
                    cancellationToken).ConfigureAwait(false);
                return;
            }

            approvalId = Guid.NewGuid().ToString();

            // The token is what the dispatcher checks, and it is bound to this request and this
            // action id: an approval for one call cannot be replayed onto another.
            approvalToken = new Tools.ApprovalToken(approvalId, requestId, actionId, expiresAt, autoApproved);

            await SendAsync(
                socket,
                "approval_result",
                new
                {
                    request_id = requestId,
                    action_id = actionId,
                    // "auto" is the machine's own policy, not a person's click: the trail has to
                    // tell them apart, or it records consent that never happened.
                    decision = autoApproved ? "auto" : "approved",
                    approval_id = approvalId,
                },
                cancellationToken).ConfigureAwait(false);
        }

        // The token was created at the top of this method, so a cancel could reach this call even
        // while the approval window was still open.

        Tools.ToolOutcome outcome;
        try
        {
            outcome = await _dispatcher.ExecuteAsync(tool, args, actionId, approvalToken, callCancellation.Token).ConfigureAwait(false);
        }
        catch (OperationCanceledException)
        {
            // Cancelled by the server: answer with the documented code rather than silence, so the
            // caller learns the call did not run to completion.
            await SendResponseAsync(
                socket,
                requestId,
                new
                {
                    ok = false,
                    error = new { code = "E_CANCELLED", message = "The call was cancelled." },
                    elapsed_ms = started.ElapsedMilliseconds,
                },
                cancellationToken).ConfigureAwait(false);
            return;
        }

        if (callCancellation.IsCancellationRequested && outcome.Ok) return;
        object response = outcome.Ok
            ? new { ok = true, result = outcome.Result, elapsed_ms = started.ElapsedMilliseconds, approval_id = approvalId }
            : new
            {
                ok = false,
                error = new { code = outcome.ErrorCode ?? "E_INTERNAL", message = outcome.ErrorMessage ?? "The call failed." },
                elapsed_ms = started.ElapsedMilliseconds,
                approval_id = approvalId,
            };

        await SendResponseAsync(socket, requestId, response, cancellationToken).ConfigureAwait(false);
    }

    private Task SendAsync(ClientWebSocket socket, string type, object payload, CancellationToken cancellationToken)
    {
        return SendAsync(socket, type, payload, Guid.NewGuid().ToString(), cancellationToken);
    }

    private Task SendResponseAsync(ClientWebSocket socket, string requestId, object payload, CancellationToken cancellationToken)
    {
        return SendAsync(socket, "response", payload, requestId, cancellationToken);
    }

    private async Task SendAsync(ClientWebSocket socket, string type, object payload, string id, CancellationToken cancellationToken)
    {
        if (socket.State != WebSocketState.Open)
        {
            return;
        }

        var envelope = JsonSerializer.Serialize(new
        {
            v = ProtocolVersion,
            id,
            type,
            ts = DateTime.UtcNow.ToString("O", System.Globalization.CultureInfo.InvariantCulture),
            nonce = Convert.ToBase64String(Guid.NewGuid().ToByteArray()).TrimEnd('=').Replace('+', '-').Replace('/', '_'),
            payload,
        });

        var bytes = Encoding.UTF8.GetBytes(envelope);

        await _sendLock.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            await socket.SendAsync(new ArraySegment<byte>(bytes), WebSocketMessageType.Text, endOfMessage: true, cancellationToken).ConfigureAwait(false);
        }
        finally
        {
            _sendLock.Release();
        }
    }

    /// <summary>
    /// Which tools change the machine. The device keeps its own list on purpose: the server's
    /// catalogue can say what it likes, and the machine still decides what it will ask about.
    /// </summary>
    private static bool NeedsApproval(string tool) => tool is "fs_write" or "fs_delete" or "run_command";

    /// <summary>http(s) becomes ws(s); the path is already /agent-ws.</summary>
    private static Uri ToWebSocketUri(Uri endpoint)
    {
        var builder = new UriBuilder(endpoint)
        {
            Scheme = endpoint.Scheme == "https" ? "wss" : "ws",
        };
        return builder.Uri;
    }
}
