using System.Net;
using System.Net.Http.Json;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using Regency.Agent.Core.Identity;

namespace Regency.Agent.Core.Pairing;

/// <summary>What the agent tells the server about the machine it runs on.</summary>
public sealed record DeviceDescription(string Name, string Host, string Os, string Arch, string AgentVersion);

/// <summary>The device row the server created.</summary>
public sealed record PairingResult(string DeviceId, string Status, string AccountEmail);

/// <summary>Raised when pairing cannot finish, with a message fit to show the person.</summary>
public sealed class PairingException : Exception
{
    public PairingException(string message) : base(message)
    {
    }

    public PairingException(string message, Exception inner) : base(message, inner)
    {
    }
}

/// <summary>
/// Pairing, in the order plan 4.8 fixes: the key exists first, the person signs in inside this
/// app, this app shows the account, the person confirms on this machine, and only then does the
/// server learn the public key.
///
/// A code from the dashboard is the path the app takes; SignInAsync below is the older browser
/// path, kept because the server still serves it for a machine with a browser.
///
/// The sign-in is a browser window, because Google will not render inside an embedded control any
/// more, and because a system browser is the one the person already trusts. The browser comes
/// back to a listener on 127.0.0.1 that exists only for this pairing attempt.
/// </summary>
public sealed class PairingClient : IDisposable
{
    private static readonly TimeSpan SignInTimeout = TimeSpan.FromMinutes(5);

    private readonly HttpClient _http;
    private readonly Uri _serverBase;

    public PairingClient(Uri serverBase, HttpClient http)
    {
        // Refused here rather than at the first request: a pairing code and a public key must
        // never travel to a remote host in the clear.
        _serverBase = Regency.Agent.Core.Channel.ServerEndpoint.Validate(
            serverBase ?? throw new ArgumentNullException(nameof(serverBase)));
        _http = http ?? throw new ArgumentNullException(nameof(http));
    }

    /// <summary>
    /// Open the sign-in and wait for the loopback redirect. Returns the one-time pair code and the
    /// PKCE verifier that the server will check on confirm.
    /// </summary>
    public async Task<(string PairCode, string Verifier)> SignInAsync(CancellationToken cancellationToken)
    {
        var port = FreeLoopbackPort();
        var prefix = $"http://127.0.0.1:{port}/pair/callback/";
        var verifier = Base64Url(RandomNumberGenerator.GetBytes(32));
        var challenge = Base64Url(SHA256.HashData(Encoding.ASCII.GetBytes(verifier)));
        var state = Base64Url(RandomNumberGenerator.GetBytes(16));

        using var listener = new HttpListener();
        listener.Prefixes.Add(prefix);
        try
        {
            listener.Start();
        }
        catch (HttpListenerException error)
        {
            throw new PairingException("The app could not open a local port for the sign-in.", error);
        }

        var startUrl = new Uri(
            _serverBase,
            "/api/pair/native/start?redirect_uri=" + Uri.EscapeDataString(prefix)
            + "&code_challenge=" + challenge
            + "&state=" + state);

        OpenInBrowser(startUrl);

        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(SignInTimeout);

        HttpListenerContext context;
        try
        {
            context = await listener.GetContextAsync().WaitAsync(timeout.Token).ConfigureAwait(false);
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            throw new PairingException("Sign-in was not completed in time. Try again.");
        }

        var query = context.Request.QueryString;
        var returnedState = query["state"];
        var pairCode = query["pair_code"];
        var errorCode = query["error"];

        await WriteBrowserReplyAsync(context, errorCode is null && pairCode is not null).ConfigureAwait(false);

        if (!string.Equals(returnedState, state, StringComparison.Ordinal))
        {
            throw new PairingException("The sign-in came back for a different request. Try again.");
        }
        if (errorCode is not null)
        {
            throw new PairingException(DescribeError(errorCode));
        }
        if (string.IsNullOrEmpty(pairCode))
        {
            throw new PairingException("Sign-in finished without a pairing code. Try again.");
        }

        return (pairCode, verifier);
    }

    /// <summary>Which account is this machine about to join? Shown, never typed.</summary>
    public async Task<string> IdentifyAsync(string pairCode, string? verifier, CancellationToken cancellationToken)
    {
        using var response = await _http
            .PostAsJsonAsync(new Uri(_serverBase, "/api/pair/identify"), new { pair_code = pairCode, code_verifier = verifier }, cancellationToken)
            .ConfigureAwait(false);

        if (!response.IsSuccessStatusCode)
        {
            throw new PairingException(await DescribeFailureAsync(response, cancellationToken).ConfigureAwait(false));
        }

        var body = await response.Content.ReadFromJsonAsync<IdentifyResponse>(cancellationToken).ConfigureAwait(false);
        return body?.Email ?? throw new PairingException("The server did not say which account this is.");
    }

    /// <summary>Confirm on this machine, and let the server write the device row.</summary>
    public async Task<PairingResult> ConfirmAsync(
        string pairCode,
        string? verifier,
        DeviceKey key,
        DeviceDescription device,
        CancellationToken cancellationToken)
    {
        var payload = new
        {
            pair_code = pairCode,
            code_verifier = verifier,
            public_key = Convert.ToBase64String(key.PublicKey),
            key_alg = "ed25519",
            device = new
            {
                name = device.Name,
                host = device.Host,
                os = device.Os,
                arch = device.Arch,
                agent_version = device.AgentVersion,
            },
        };

        using var response = await _http
            .PostAsJsonAsync(new Uri(_serverBase, "/api/pair/confirm"), payload, cancellationToken)
            .ConfigureAwait(false);

        if (!response.IsSuccessStatusCode)
        {
            throw new PairingException(await DescribeFailureAsync(response, cancellationToken).ConfigureAwait(false));
        }

        var body = await response.Content.ReadFromJsonAsync<ConfirmResponse>(cancellationToken).ConfigureAwait(false);
        if (body?.DeviceId is null || body.Status is null)
        {
            throw new PairingException("The server did not return a device.");
        }
        return new PairingResult(body.DeviceId, body.Status, body.AccountEmail ?? string.Empty);
    }

    public void Dispose() => _http.Dispose();

    private static int FreeLoopbackPort()
    {
        var probe = new TcpListener(IPAddress.Loopback, 0);
        probe.Start();
        try
        {
            return ((IPEndPoint)probe.LocalEndpoint).Port;
        }
        finally
        {
            probe.Stop();
        }
    }

    private static void OpenInBrowser(Uri url)
    {
        try
        {
            using var process = System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(url.AbsoluteUri)
            {
                UseShellExecute = true,
            });
        }
        catch (Exception error) when (error is System.ComponentModel.Win32Exception or InvalidOperationException)
        {
            throw new PairingException("The browser could not be opened for sign-in.", error);
        }
    }

    private static async Task WriteBrowserReplyAsync(HttpListenerContext context, bool success)
    {
        var message = success
            ? "تم. ارجع للتطبيق وكمّل التأكيد. — Done. Go back to the app and confirm."
            : "مش هينفع نكمل. ارجع للتطبيق. — Could not continue. Go back to the app.";
        var html = "<!doctype html><meta charset=\"utf-8\"><title>Regency</title>"
            + "<body style=\"font-family:system-ui;padding:3rem;line-height:1.6\"><p dir=\"auto\">"
            + WebUtility.HtmlEncode(message)
            + "</p></body>";
        var bytes = Encoding.UTF8.GetBytes(html);
        context.Response.ContentType = "text/html; charset=utf-8";
        context.Response.ContentLength64 = bytes.Length;
        try
        {
            await context.Response.OutputStream.WriteAsync(bytes).ConfigureAwait(false);
            context.Response.Close();
        }
        catch (HttpListenerException)
        {
            // The browser closed the tab before we answered. Nothing to do.
        }
    }

    private static async Task<string> DescribeFailureAsync(HttpResponseMessage response, CancellationToken cancellationToken)
    {
        try
        {
            var body = await response.Content.ReadFromJsonAsync<ErrorResponse>(cancellationToken).ConfigureAwait(false);
            if (body?.Code is not null)
            {
                return DescribeError(body.Code);
            }
        }
        catch (JsonException)
        {
            // Not our error shape; fall through to the generic message.
        }
        return $"The server refused the pairing ({(int)response.StatusCode}).";
    }

    private static string DescribeError(string code) => code switch
    {
        "E_NOT_INVITED" => "This account is not invited to the closed beta yet.",
        "E_EMAIL_UNVERIFIED" => "Google has not verified this email address.",
        "E_EMAIL_IN_USE" => "This email address is already attached to another sign-in.",
        "E_ACCOUNT_INACTIVE" => "This account is not active.",
        "E_OAUTH_DENIED" => "Sign-in was cancelled.",
        "E_OAUTH_UPSTREAM" => "Google sign-in could not be completed. Try again.",
        "E_DEVICE_LIMIT" => "This account already has two devices. Revoke one in the dashboard first.",
        "E_PAIR_CODE_INVALID" => "This pairing attempt expired. Start again.",
        _ => "Pairing could not be completed. Try again.",
    };

    private static string Base64Url(byte[] bytes) =>
        Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');

    private sealed record IdentifyResponse(
        [property: JsonPropertyName("email")] string? Email);

    private sealed record ConfirmResponse(
        [property: JsonPropertyName("device_id")] string? DeviceId,
        [property: JsonPropertyName("status")] string? Status,
        [property: JsonPropertyName("account_email")] string? AccountEmail);

    private sealed record ErrorResponse(
        [property: JsonPropertyName("code")] string? Code);
}
