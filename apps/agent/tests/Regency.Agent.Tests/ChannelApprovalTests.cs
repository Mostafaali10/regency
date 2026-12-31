using System.Net;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using Regency.Agent.Core.Channel;
using Regency.Agent.Core.Identity;
using Regency.Agent.Core.Tools;
using Regency.Agent.Journal;
using Xunit;

namespace Regency.Agent.Tests;

/// <summary>
/// The whole journey, not its halves: the real channel client, the real dispatcher and a real
/// socket, with a stand-in for the window the person clicks. The dispatcher tests prove the rules
/// and the window is a WinForms dialog nothing in a test can click, so this is where "a call goes
/// out, the person is asked, the machine changes, the caller hears back" is actually run.
/// </summary>
public sealed class ChannelApprovalTests : IDisposable
{
    private readonly string _root;
    private readonly FsTools _fs;
    private readonly ActionJournal _journal;
    private readonly ToolDispatcher _dispatcher;

    private readonly Xunit.Abstractions.ITestOutputHelper _output;

    public ChannelApprovalTests(Xunit.Abstractions.ITestOutputHelper output)
    {
        _output = output;
        _root = Directory.CreateTempSubdirectory("regency-channel-").FullName;
        _fs = new FsTools(new[] { _root });
        _journal = new ActionJournal(Path.Combine(_root, ".journal"));
        _dispatcher = new ToolDispatcher(_fs, _journal);
    }

    [Fact]
    public async Task D10_CancelDuringAppendDiscardsStagedBytes()
    {
        var path = Path.Combine(_root, "keep.txt");
        const long size = 64 * 1024 * 1024;
        using (var file = File.Create(path)) file.SetLength(size);
        using var cancel = new CancellationTokenSource();
        var write = Task.Run(() => _fs.WriteAsync(path, "extra", "append", false, cancel.Token));
        var staged = SpinWait.SpinUntil(
            () => Directory.EnumerateFiles(_root, "*.tmp").Any() || write.IsCompleted,
            TimeSpan.FromSeconds(5));
        cancel.Cancel();
        var result = await write;
        Assert.True(staged);
        Assert.Equal("E_CANCELLED", result.ErrorCode);
        Assert.Equal(size, new FileInfo(path).Length);
        Assert.Empty(Directory.EnumerateFiles(_root, "*.tmp"));
    }

    [Theory]
    [InlineData("pause")]
    [InlineData("revoke")]
    public async Task D05_D10_StopDrainsPromptsBeforeAcknowledging(string control)
    {
        var (listener, endpoint) = Listen();
        using var owned = listener;
        using var stop = new CancellationTokenSource(TimeSpan.FromSeconds(8));
        var opened = new TaskCompletionSource<CancellationToken>(TaskCreationOptions.RunContinuationsAsynchronously);
        var path = Path.Combine(_root, "waiting.txt");
        File.WriteAllText(path, "original");
        await using var client = new AgentChannelClient(endpoint, "device-1", DeviceKey.Generate(), "test",
            TimeSpan.FromMinutes(5), (_, _) => { }, _dispatcher, prompt =>
            {
                opened.TrySetResult(prompt.Cancellation);
                return new TaskCompletionSource<bool>().Task;
            });
        var run = client.RunAsync(stop.Token);
        try
        {
            using var socket = await AcceptAsync(listener).WaitAsync(stop.Token);
            await SendAsync(socket, "challenge", new { nonce = "pause-test" });
            await ReceiveAsync(socket);
            await SendAsync(socket, "auth_ok", new { session_id = Guid.NewGuid() });
            await ReceiveAsync(socket);
            await SendAsync(socket, "request", new { tool = "fs_write",
                args = new { path, content = "unexpected", mode = "overwrite" }, action_id = "wait" });
            var window = await opened.Task.WaitAsync(stop.Token);
            var id = Guid.NewGuid().ToString();
            var elapsed = System.Diagnostics.Stopwatch.StartNew();
            await SendAsync(socket, control, new { }, id);
            while (true)
            {
                var message = await ReceiveAsync(socket).WaitAsync(TimeSpan.FromSeconds(2));
                if (message.GetProperty("type").GetString() != "stop_ack") continue;
                Assert.Equal(id, message.GetProperty("id").GetString());
                Assert.True(window.IsCancellationRequested);
                Assert.Equal("original", File.ReadAllText(path));
                _output.WriteLine($"{control} to drained prompt acknowledgement: {elapsed.ElapsedMilliseconds} ms");
                Assert.True(elapsed.ElapsedMilliseconds < 2000);
                break;
            }
        }
        finally
        {
            stop.Cancel();
            await Swallow(run);
        }
    }

    [Fact]
    public async Task D10_RevocationStopsDescendantsEvenWhenTheirParentAlreadyExited()
    {
        var marker = Path.Combine(_root, "child.pid");
        var program = Path.Combine(Environment.SystemDirectory, "WindowsPowerShell", "v1.0", "powershell.exe");
        // The child must outlive both budgets if the job fails to terminate it.
        var command = "$p = Start-Process ping.exe -ArgumentList '-n 60 127.0.0.1' -WindowStyle Hidden -PassThru; " +
            "[IO.File]::WriteAllText((Join-Path $pwd 'child.pid'), [string]$p.Id)";
        var request = new ExecRequest("req", "action", program,
            new[] { "-NoProfile", "-NonInteractive", "-Command", command }, _root, 20);
        using var revoke = new CancellationTokenSource();
        var approval = new ApprovalToken("local", "req", "action", DateTimeOffset.UtcNow.AddMinutes(1));
        var running = new ExecTools(_fs).RunAsync(request, approval, revoke.Token);
        // Allow the command's 20 s deadline to report its own outcome before the test watchdog.
        ExecResult result;
        try { result = await running.WaitAsync(TimeSpan.FromSeconds(25)); }
        catch (TimeoutException)
        {
            revoke.Cancel();
            throw new TimeoutException("Parent and job cleanup did not finish within 25 seconds.");
        }
        Assert.True(result.Ok, $"Parent failed before revocation: {result.ErrorCode}");
        Assert.Equal(0, result.ExitCode);
        var childId = int.Parse(File.ReadAllText(marker), System.Globalization.CultureInfo.InvariantCulture);
        var timer = System.Diagnostics.Stopwatch.StartNew();
        revoke.Cancel();
        System.Diagnostics.Process? child;
        try { child = System.Diagnostics.Process.GetProcessById(childId); }
        catch (ArgumentException) { return; }
        using (child)
        {
            Assert.True(child.WaitForExit(5000),
                $"Descendant {childId} still running after {timer.ElapsedMilliseconds} ms (5 s exit budget).");
        }
    }

    [Fact]
    public async Task D10_RevokeAcknowledgesOnlyAfterParentAndChildExit()
    {
        var (listener, endpoint) = Listen();
        using var owned = listener;
        using var stop = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        await using var client = new AgentChannelClient(endpoint, "device-1", DeviceKey.Generate(), "test",
            TimeSpan.FromMinutes(5), (_, _) => { }, _dispatcher, _ => Task.FromResult(true));
        var run = client.RunAsync(stop.Token);
        try
        {
            using var socket = await AcceptAsync(listener).WaitAsync(stop.Token);
            await SendAsync(socket, "challenge", new { nonce = "tree" });
            await ReceiveAsync(socket);
            await SendAsync(socket, "auth_ok", new { session_id = Guid.NewGuid() });
            await ReceiveAsync(socket);
            var program = Path.Combine(Environment.SystemDirectory, "WindowsPowerShell", "v1.0", "powershell.exe");
            var command = "$p = Start-Process ping.exe -ArgumentList '-n 15 127.0.0.1' -WindowStyle Hidden -PassThru; " +
                "[IO.File]::WriteAllText((Join-Path $pwd 'tree.pid'), [string]$PID + ',' + [string]$p.Id); " +
                "Start-Sleep -Seconds 15";
            await SendAsync(socket, "request", new { tool = "run_command", action_id = "tree",
                args = new { program, args = new[] { "-NoProfile", "-NonInteractive", "-Command", command },
                    cwd = _root, timeout_s = 20 } });
            var marker = Path.Combine(_root, "tree.pid");
            while (!File.Exists(marker) || new FileInfo(marker).Length == 0) await Task.Delay(20, stop.Token);
            var ids = File.ReadAllText(marker).Split(',');
            using var parent = System.Diagnostics.Process.GetProcessById(int.Parse(ids[0]));
            using var child = System.Diagnostics.Process.GetProcessById(int.Parse(ids[1]));
            Assert.False(parent.HasExited);
            Assert.False(child.HasExited);

            var id = Guid.NewGuid().ToString();
            var timer = System.Diagnostics.Stopwatch.StartNew();
            await SendAsync(socket, "revoke", new { }, id);
            while (true)
            {
                var message = await ReceiveAsync(socket).WaitAsync(TimeSpan.FromSeconds(2));
                if (message.GetProperty("type").GetString() != "stop_ack") continue;
                Assert.Equal(id, message.GetProperty("id").GetString());
                break;
            }
            _output.WriteLine($"Revoke to drained process tree acknowledgement: {timer.ElapsedMilliseconds} ms");
            Assert.True(parent.HasExited);
            Assert.True(child.HasExited);
            Assert.True(timer.ElapsedMilliseconds < 2000);
        }
        finally
        {
            stop.Cancel();
            await Swallow(run);
        }
    }

    [Fact]
    public async Task D10_PreCancelledFileCallsDoNotCreateDirectories()
    {
        var parent = Path.Combine(_root, "cancelled");
        var quarantine = Path.Combine(_root, "trash");
        var path = Path.Combine(_root, "keep.txt");
        File.WriteAllText(path, "original");
        var cancelled = new CancellationToken(true);
        var write = await _fs.WriteAsync(Path.Combine(parent, "child.txt"), "value", "create", true, cancelled);
        var delete = _fs.Delete(path, false, quarantine, cancelled);
        Assert.Equal("E_CANCELLED", write.ErrorCode);
        Assert.Equal("E_CANCELLED", delete.ErrorCode);
        Assert.False(Directory.Exists(parent));
        Assert.False(Directory.Exists(quarantine));
        Assert.Equal("original", File.ReadAllText(path));
    }

    public void Dispose()
    {
        try
        {
            Directory.Delete(_root, recursive: true);
        }
        catch (IOException)
        {
        }
    }

    [Fact]
    public async Task AnApprovedWriteRunsAndIsAnsweredOnTheRequestIdItArrivedOn()
    {
        var (listener, endpoint) = Listen();

        using (listener)
        {
            var path = Path.Combine(_root, "through-the-channel.txt");
            var seen = new List<string>();

            var server = Task.Run(async () =>
            {
                var socket = await AcceptAsync(listener);
                await SendAsync(socket, "challenge", new { nonce = "nonce-1" });

                seen.Add((await ReceiveAsync(socket)).GetProperty("type").GetString()!);
                await SendAsync(socket, "auth_ok", new { device_id = "device-1" });

                seen.Add((await ReceiveAsync(socket)).GetProperty("type").GetString()!);

                await SendAsync(
                    socket,
                    "request",
                    new { tool = "fs_write", args = new { path, content = "written through the channel", mode = "overwrite" }, action_id = "action-1" },
                    id: "request-1");

                while (true)
                {
                    var message = await ReceiveAsync(socket);
                    var type = message.GetProperty("type").GetString()!;
                    seen.Add(type);

                    if (type == "response")
                    {
                        return message;
                    }
                }
            });

            using var stop = new CancellationTokenSource(TimeSpan.FromSeconds(20));
            await using var client = new AgentChannelClient(
                endpoint,
                "device-1",
                DeviceKey.Generate(),
                "test",
                TimeSpan.FromMinutes(5),
                (_, _) => { },
                _dispatcher,
                _ => Task.FromResult(true));

            var run = client.RunAsync(stop.Token);
            var response = await server;

            stop.Cancel();
            await Swallow(run);

            Assert.Equal("request-1", response.GetProperty("id").GetString());
            Assert.True(response.GetProperty("payload").GetProperty("ok").GetBoolean());
            Assert.Equal("written through the channel", File.ReadAllText(path));

            // The order is the promise: the person was asked before anything ran.
            Assert.Contains("approval_pending", seen);
            Assert.Contains("approval_result", seen);
            Assert.True(seen.IndexOf("approval_pending") < seen.IndexOf("response"));
        }
    }

    [Fact]
    public async Task ACancelDuringTheApprovalWindowClosesTheWindowAndChangesNothing()
    {
        var (listener, endpoint) = Listen();

        using (listener)
        {
            // Use a replacement so the test also checks that cancellation preserves the original.
            File.WriteAllText(Path.Combine(_root, "cancelled-before-it-ran.txt"), "original content");
            var path = Path.Combine(_root, "cancelled-before-it-ran.txt");
            CancellationToken window = default;

            var server = Task.Run(async () =>
            {
                var socket = await AcceptAsync(listener);
                await SendAsync(socket, "challenge", new { nonce = "nonce-2" });
                await ReceiveAsync(socket);
                await SendAsync(socket, "auth_ok", new { device_id = "device-1" });
                await ReceiveAsync(socket);

                await SendAsync(
                    socket,
                    "request",
                    new { tool = "fs_write", args = new { path, content = "should never be written", mode = "overwrite" }, action_id = "action-2" },
                    id: "request-2");

                // Wait for the window to open, then take the caller away while it is still open.
                while (true)
                {
                    var message = await ReceiveAsync(socket);
                    var type = message.GetProperty("type").GetString()!;

                    if (type == "approval_pending")
                    {
                        await SendAsync(socket, "cancel", new { request_id = "request-2", reason = "caller gave up" });
                        continue;
                    }

                    if (type == "response")
                    {
                        return message;
                    }
                }
            });

            using var stop = new CancellationTokenSource(TimeSpan.FromSeconds(20));
            await using var client = new AgentChannelClient(
                endpoint,
                "device-1",
                DeviceKey.Generate(),
                "test",
                TimeSpan.FromMinutes(5),
                (_, _) => { },
                _dispatcher,
                prompt =>
                {
                    // The window that never gets an answer: the cancel has to reach it, not wait
                    // out its own expiry.
                    window = prompt.Cancellation;
                    return new TaskCompletionSource<bool>().Task;
                });

            var run = client.RunAsync(stop.Token);
            var response = await server;

            stop.Cancel();
            await Swallow(run);

            Assert.Equal("request-2", response.GetProperty("id").GetString());
            Assert.False(response.GetProperty("payload").GetProperty("ok").GetBoolean());
            Assert.Equal("E_CANCELLED", response.GetProperty("payload").GetProperty("error").GetProperty("code").GetString());
            Assert.Equal("original content", File.ReadAllText(path));

            // The window was told to close, and the entry it was waiting on is gone with it.
            Assert.True(window.CanBeCanceled);
            Assert.True(window.IsCancellationRequested);
        }
    }

    /// <summary>
    /// A window nobody can see is not an approval. When the machine reports that no interactive
    /// session is available, the call is refused with its own code and no prompt is opened at all.
    /// </summary>
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task D06_LockedSessionRefusesWritesOutsideWorkspace(bool existing)
    {
        var (listener, endpoint) = Listen();

        using (listener)
        {
            var path = Path.Combine(_root, "nobody-can-answer.txt");
            if (existing) File.WriteAllText(path, "original content");
            var asked = 0;
            var seen = new List<string>();

            var server = Task.Run(async () =>
            {
                var socket = await AcceptAsync(listener);
                await SendAsync(socket, "challenge", new { nonce = "nonce-4" });
                await ReceiveAsync(socket);
                await SendAsync(socket, "auth_ok", new { device_id = "device-1" });
                await ReceiveAsync(socket);

                await SendAsync(
                    socket,
                    "request",
                    new { tool = "fs_write", args = new { path, content = "must not be written", mode = "overwrite" }, action_id = "action-4" },
                    id: "request-4");

                while (true)
                {
                    var message = await ReceiveAsync(socket);
                    var type = message.GetProperty("type").GetString()!;
                    seen.Add(type);

                    if (type == "response")
                    {
                        return message;
                    }
                }
            });

            using var stop = new CancellationTokenSource(TimeSpan.FromSeconds(20));
            await using var client = new AgentChannelClient(
                endpoint,
                "device-1",
                DeviceKey.Generate(),
                "test",
                TimeSpan.FromMinutes(5),
                (_, _) => { },
                _dispatcher,
                _ => { asked++; return Task.FromResult(true); },
                () => false);

            var run = client.RunAsync(stop.Token);
            var response = await server;

            stop.Cancel();
            await Swallow(run);

            Assert.Equal("request-4", response.GetProperty("id").GetString());
            Assert.False(response.GetProperty("payload").GetProperty("ok").GetBoolean());
            Assert.Equal(
                "E_NO_INTERACTIVE_SESSION",
                response.GetProperty("payload").GetProperty("error").GetProperty("code").GetString());

            // No window was opened, no approval was ever reported to the server, and the file is
            // exactly as it was.
            Assert.Equal(0, asked);
            Assert.DoesNotContain("approval_pending", seen);
            if (existing) Assert.Equal("original content", File.ReadAllText(path));
            else Assert.False(File.Exists(path));
        }
    }

    /// <summary>
    /// A command that is already running when the channel dies must not finish quietly and must not
    /// deliver a result later: the socket is the only way back, so the call is cancelled with it.
    /// The proof is the file the command would have written at the end of its sleep.
    /// </summary>
    [Fact]
    public async Task ACommandRunningWhenTheSocketDiesIsCancelledAndWritesNothing()
    {
        var (listener, endpoint) = Listen();

        using (listener)
        {
            var marker = Path.Combine(_root, "late-result.txt");
            var script = Path.Combine(_root, "slow.cmd");

            // ping, not timeout: the agent redirects the streams, and timeout refuses redirected
            // input, so it would fail instantly and prove nothing.
            File.WriteAllText(
                script,
                "@echo off\r\nping -n 9 127.0.0.1 >nul\r\necho late > \"" + marker + "\"\r\n");

            var server = Task.Run(async () =>
            {
                var socket = await AcceptAsync(listener);
                await SendAsync(socket, "challenge", new { nonce = "nonce-5" });
                await ReceiveAsync(socket);
                await SendAsync(socket, "auth_ok", new { device_id = "device-1" });
                await ReceiveAsync(socket);

                await SendAsync(
                    socket,
                    "request",
                    new
                    {
                        tool = "run_command",
                        args = new { program = "cmd.exe", args = new[] { "/c", script }, cwd = _root, timeout_s = 60 },
                        action_id = "action-5",
                    },
                    id: "request-5");

                // The approval is answered at once; the command is running by the time the socket
                // goes away.
                while (true)
                {
                    var message = await ReceiveAsync(socket);

                    if (message.GetProperty("type").GetString() == "approval_result")
                    {
                        await Task.Delay(1500);
                        socket.Abort();
                        return;
                    }
                }
            });

            using var stop = new CancellationTokenSource(TimeSpan.FromSeconds(40));
            await using var client = new AgentChannelClient(
                endpoint,
                "device-1",
                DeviceKey.Generate(),
                "test",
                TimeSpan.FromMinutes(5),
                (_, _) => { },
                _dispatcher,
                _ => Task.FromResult(true));

            var run = client.RunAsync(stop.Token);
            await server;

            // Left alone, the command would have written the marker at about eight seconds.
            await Task.Delay(TimeSpan.FromSeconds(11));

            stop.Cancel();
            await Swallow(run);

            Assert.False(File.Exists(marker), "the command kept running after the channel died");
        }
    }

    private static (HttpListener Listener, Uri Endpoint) Listen()
    {
        var probe = new TcpListener(IPAddress.Loopback, 0);
        probe.Start();
        var port = ((IPEndPoint)probe.LocalEndpoint).Port;
        probe.Stop();

        var listener = new HttpListener();
        listener.Prefixes.Add($"http://127.0.0.1:{port}/");
        listener.Start();

        return (listener, new Uri($"http://127.0.0.1:{port}/"));
    }

    private static async Task<WebSocket> AcceptAsync(HttpListener listener)
    {
        var context = await listener.GetContextAsync();
        return (await context.AcceptWebSocketAsync(null)).WebSocket;
    }

    private static Task SendAsync(WebSocket socket, string type, object payload, string? id = null)
    {
        var envelope = JsonSerializer.Serialize(new
        {
            v = 1,
            id = id ?? Guid.NewGuid().ToString(),
            type,
            ts = DateTimeOffset.UtcNow.ToString("O"),
            payload,
        });

        return socket.SendAsync(
            Encoding.UTF8.GetBytes(envelope),
            WebSocketMessageType.Text,
            endOfMessage: true,
            CancellationToken.None);
    }

    private static async Task<JsonElement> ReceiveAsync(WebSocket socket)
    {
        var buffer = new byte[16 * 1024];
        using var stream = new MemoryStream();

        while (true)
        {
            var result = await socket.ReceiveAsync(buffer, CancellationToken.None);

            if (result.MessageType == WebSocketMessageType.Close)
            {
                throw new InvalidOperationException("the client closed before answering");
            }

            stream.Write(buffer, 0, result.Count);

            if (result.EndOfMessage)
            {
                break;
            }
        }

        using var document = JsonDocument.Parse(stream.ToArray());
        return document.RootElement.Clone();
    }

    private static async Task Swallow(Task run)
    {
        try
        {
            await run;
        }
        catch (OperationCanceledException)
        {
        }
        catch (Exception)
        {
            // A cancelled run is allowed to end however the socket ends.
        }
    }

    [Fact]
    public async Task ADroppedSocketCancelsTheCallThatWasWaitingForApproval()
    {
        var (listener, endpoint) = Listen();

        using (listener)
        {
            // Same reason as above: the write has to have something to replace before the
            // machine will stop and ask about it.
            File.WriteAllText(Path.Combine(_root, "dropped-mid-approval.txt"), "original content");
            var path = Path.Combine(_root, "dropped-mid-approval.txt");
            CancellationToken window = default;

            var server = Task.Run(async () =>
            {
                var socket = await AcceptAsync(listener);
                await SendAsync(socket, "challenge", new { nonce = "nonce-3" });
                await ReceiveAsync(socket);
                await SendAsync(socket, "auth_ok", new { device_id = "device-1" });
                await ReceiveAsync(socket);

                await SendAsync(
                    socket,
                    "request",
                    new { tool = "fs_write", args = new { path, content = "nobody is left to answer", mode = "overwrite" }, action_id = "action-3" },
                    id: "request-3");

                while (true)
                {
                    var message = await ReceiveAsync(socket);

                    if (message.GetProperty("type").GetString() == "approval_pending")
                    {
                        // The server gives up and the connection dies under the call: it has
                        // already told its caller the outcome is unknown, so this machine must not
                        // run the call if the person clicks yes a moment later.
                        socket.Abort();
                        return;
                    }
                }
            });

            using var stop = new CancellationTokenSource(TimeSpan.FromSeconds(20));
            await using var client = new AgentChannelClient(
                endpoint,
                "device-1",
                DeviceKey.Generate(),
                "test",
                TimeSpan.FromMinutes(5),
                (_, _) => { },
                _dispatcher,
                prompt =>
                {
                    window = prompt.Cancellation;
                    return new TaskCompletionSource<bool>().Task;
                });

            var run = client.RunAsync(stop.Token);
            await server;

            // The window has to be told, not left standing on a call that no longer exists.
            for (var i = 0; i < 50 && !window.IsCancellationRequested; i++)
            {
                await Task.Delay(100);
            }

            stop.Cancel();
            await Swallow(run);

            Assert.True(window.CanBeCanceled);
            Assert.True(window.IsCancellationRequested);
            Assert.Equal("original content", File.ReadAllText(path));
        }
    }
}
