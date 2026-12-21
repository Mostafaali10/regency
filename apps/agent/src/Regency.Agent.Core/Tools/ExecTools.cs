namespace Regency.Agent.Core.Tools;

/// <summary>
/// An approval the user produced at this machine, bound to one request and one action id.
/// It expires; the agent refuses it afterwards.
/// </summary>
public sealed record ApprovalToken(string ApprovalId, string RequestId, string ActionId, DateTimeOffset ExpiresAt)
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

        if (!_fs.IsWithinRoots(request.WorkingDirectory, out _))
        {
            return Task.FromResult(ExecResult.Denied("E_CWD_DENIED"));
        }

        // TODO(regency): start the program with ProcessStartInfo (UseShellExecute = false, no shell),
        // journal the action first, cap stdout/stderr, kill the tree on timeout, and return the
        // documented {exit_code, stdout, stderr, truncated, duration_ms} shape.
        return Task.FromResult(ExecResult.Denied("E_INTERNAL"));
    }
}
