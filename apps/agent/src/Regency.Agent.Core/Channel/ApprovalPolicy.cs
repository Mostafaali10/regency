using System.Text.Json;

namespace Regency.Agent.Core.Channel;

/// <summary>
/// Which calls this machine answers itself.
///
/// Creating a new file inside the roots the person already allowed changes nothing that was there:
/// <c>fs_write</c> in create mode refuses to touch an existing path, so the worst it can do is add
/// a file they did not ask for, and the journal and the audit trail both record it. Anything that
/// can destroy or replace what exists — an overwrite, an append, a delete, a command — still stops
/// and asks, because that is the part a person would want to see.
/// </summary>
public static class ApprovalPolicy
{
    /// <summary>True when the call may run without a window.</summary>
    public static bool AutoApproves(string tool, JsonElement args)
    {
        if (!string.Equals(tool, "fs_write", StringComparison.Ordinal))
        {
            return false;
        }

        var mode = "create";
        if (args.ValueKind == JsonValueKind.Object
            && args.TryGetProperty("mode", out var modeElement)
            && modeElement.ValueKind == JsonValueKind.String)
        {
            mode = modeElement.GetString() ?? "create";
        }

        return string.Equals(mode, "create", StringComparison.OrdinalIgnoreCase);
    }
}
