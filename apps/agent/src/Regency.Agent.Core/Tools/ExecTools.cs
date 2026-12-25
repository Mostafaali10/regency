namespace Regency.Agent.Core.Tools;

/// <summary>
/// An approval the user produced at this machine, bound to one request and one action id.
/// It expires; the agent refuses it afterwards.
/// </summary>
public sealed record ApprovalToken(
    string ApprovalId,
    string RequestId,
    string ActionId,
    DateTimeOffset ExpiresAt,
    // True when the machine answered under its own policy rather than a person clicking. Such a
    // call was approved because nothing was there to replace, and the write has to hold to that:
    // a file that appeared since is not something anybody agreed to overwrite.
    bool Automatic = false)
{
    public bool IsExpired => DateTimeOffset.UtcNow >= ExpiresAt;

    public bool Matches(ExecRequest request)
    {
        ArgumentNullException.ThrowIfNull(request);

        return string.Equals(RequestId, request.RequestId, StringComparison.Ordinal)
            && string.Equals(ActionId, request.ActionId, StringComparison.Ordinal);
    }
}

public sealed record ExecRequest(
    string RequestId,
    string ActionId,
    string Program,
    IReadOnlyList<string> Args,
    string WorkingDirectory,
    int TimeoutSeconds);

public sealed record ExecResult(
    bool Ok,
    string? ErrorCode,
    int ExitCode,
    string? Stdout,
    string? Stderr,
    long DurationMs)
{
    public static ExecResult Denied(string errorCode) => new(false, errorCode, -1, null, null, 0);
}

/// <summary>
/// Program execution. There is no method here that runs anything without an approval argument,
/// and there is no shell: the program and its argument list are passed as separate values.
/// Nothing in the request can turn into elevation: the agent never elevates because the command
/// text or an argument prefix says so.
/// </summary>
public sealed class ExecTools
{
    private readonly FsTools _fs;

    public ExecTools(FsTools fs)
    {
        ArgumentNullException.ThrowIfNull(fs);
        _fs = fs;
    }

    public Task<ExecResult> RunAsync(
        ExecRequest request,
        ApprovalToken? approval,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);

        if (approval is null)
        {
            return Task.FromResult(ExecResult.Denied("E_APPROVAL_REQUIRED"));
        }

        if (!approval.Matches(request))
        {
            return Task.FromResult(ExecResult.Denied("E_APPROVAL_MISMATCH"));
        }

        if (approval.IsExpired)
        {
            return Task.FromResult(ExecResult.Denied("E_APPROVAL_EXPIRED"));
        }

        // IsAllowed, not IsWithinRoots: the roots check alone follows a reparse point straight out
        // of them, and the working directory is where the program runs.
        if (!_fs.IsAllowed(request.WorkingDirectory, out _))
        {
            return Task.FromResult(ExecResult.Denied("E_CWD_DENIED"));
        }

        return RunCoreAsync(request, cancellationToken);
    }

    /// <summary>How much of each stream is kept. The rest is dropped and reported as truncated.</summary>
    private const int MaxStreamChars = 64 * 1024;

    private static async Task<ExecResult> RunCoreAsync(ExecRequest request, CancellationToken cancellationToken)
    {
        var started = System.Diagnostics.Stopwatch.StartNew();

        var info = new System.Diagnostics.ProcessStartInfo
        {
            FileName = request.Program,
            WorkingDirectory = request.WorkingDirectory,
            // No shell: the program and its arguments stay separate values, so a semicolon or a
            // pipe inside an argument is an argument and never a second command.
            UseShellExecute = false,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            RedirectStandardInput = true,
            CreateNoWindow = true,
        };

        foreach (var argument in request.Args)
        {
            info.ArgumentList.Add(argument);
        }

        // Nothing has started yet, so a cancel that arrived while the approval was on screen can
        // still stop this here. After Start() the program is running and the machine has changed.
        if (cancellationToken.IsCancellationRequested)
        {
            return ExecResult.Denied("E_CANCELLED");
        }

        using var process = new System.Diagnostics.Process { StartInfo = info };

        try
        {
            if (!process.Start())
            {
                return ExecResult.Denied("E_SPAWN_FAILED");
            }
        }
        catch (Exception)
        {
            return ExecResult.Denied("E_SPAWN_FAILED");
        }

        // Nothing to type into: a program waiting on stdin must not hang the call.
        try
        {
            process.StandardInput.Close();
        }
        catch (IOException)
        {
            // Already gone; the exit code says what happened.
        }

        var stdout = new CappedBuffer(MaxStreamChars);
        var stderr = new CappedBuffer(MaxStreamChars);

        var readOut = stdout.PumpAsync(process.StandardOutput, cancellationToken);
        var readErr = stderr.PumpAsync(process.StandardError, cancellationToken);

        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(TimeSpan.FromSeconds(request.TimeoutSeconds));

        try
        {
            await process.WaitForExitAsync(timeout.Token).ConfigureAwait(false);
        }
        catch (OperationCanceledException)
        {
            try
            {
                // The whole tree: a program that spawned children is still this call's doing.
                process.Kill(entireProcessTree: true);
            }
            catch (InvalidOperationException)
            {
                // Already exited between the timeout and the kill.
            }

            await Task.WhenAll(readOut, readErr).ConfigureAwait(false);

            return new ExecResult(false, "E_TIMEOUT", -1, stdout.Text, stderr.Text, started.ElapsedMilliseconds);
        }

        await Task.WhenAll(readOut, readErr).ConfigureAwait(false);

        return new ExecResult(
            true,
            null,
            process.ExitCode,
            stdout.Text + (stdout.Truncated ? "\n[stdout truncated]" : string.Empty),
            stderr.Text + (stderr.Truncated ? "\n[stderr truncated]" : string.Empty),
            started.ElapsedMilliseconds);
    }

    /// <summary>
    /// Collects a stream up to a cap. A program that prints a gigabyte must not become a gigabyte
    /// on the wire, and must not fill this machine's memory on the way there.
    ///
    /// The cap is counted in characters, not bytes, because what is capped is a string: the result
    /// travels as text, a character costs two bytes in memory, and the transport's own limit is on
    /// the encoded message rather than on this buffer. Counting UTF-8 bytes here would mean
    /// measuring every chunk and risking a split character, for a limit nothing downstream needs.
    /// </summary>
    private sealed class CappedBuffer
    {
        private readonly System.Text.StringBuilder _text = new();
        private readonly int _maxChars;
        private int _written;

        public CappedBuffer(int maxChars)
        {
            _maxChars = maxChars;
        }

        public bool Truncated { get; private set; }

        public string Text => _text.ToString();

        public async Task PumpAsync(StreamReader reader, CancellationToken cancellationToken)
        {
            var buffer = new char[8192];

            while (true)
            {
                int read;

                try
                {
                    read = await reader.ReadAsync(buffer.AsMemory(), cancellationToken).ConfigureAwait(false);
                }
                catch (OperationCanceledException)
                {
                    return;
                }
                catch (IOException)
                {
                    return;
                }

                if (read == 0)
                {
                    return;
                }

                var room = _maxChars - _written;

                if (room <= 0)
                {
                    Truncated = true;
                    continue;
                }

                var take = Math.Min(room, read);
                _text.Append(buffer, 0, take);
                _written += take;

                if (take < read)
                {
                    Truncated = true;
                }
            }
        }
    }
}
