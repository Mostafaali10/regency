using System.Text.Json;
using Regency.Agent.Core.Tools;

namespace Regency.Agent.Core.Channel;

/// <summary>
/// Which calls this machine answers itself.
///
/// The question is not what the caller says it intends, it is what is on the disk. A write whose
/// target is not there yet cannot destroy anything: whether the caller labelled it create or
/// overwrite, the only possible outcome is one new file, and the journal and the audit trail both
/// record it. A write aimed at a file that already exists is the case a person wants to see,
/// because that is the one that can replace what they have. Deletes and commands always ask.
///
/// A create aimed at an existing file is left to run: the tool refuses it with E_EXISTS before it
/// touches anything, so there is nothing to ask about.
///
/// One window is unavoidable: a file that appears between this check and the write. It would have
/// to be created by something else on the same machine in the same instant, and the write is
/// journalled either way.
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

        if (args.ValueKind != JsonValueKind.Object
            || !args.TryGetProperty("path", out var pathElement)
            || pathElement.ValueKind != JsonValueKind.String)
        {
            return false;
        }

        // One parser for the mode, shared with the write itself. A policy that read "CREATE" as a
        // create while the write treated it as an overwrite would auto-approve a replacement.
        var mode = WriteMode.Normalize(
            args.TryGetProperty("mode", out var modeElement) && modeElement.ValueKind == JsonValueKind.String
                ? modeElement.GetString()
                : null);

        // A create can never replace anything: WriteAsync returns E_EXISTS and stops.
        if (mode == WriteMode.Create)
        {
            return true;
        }

        // Overwrite and append change what is there, so they only run unwatched when there is
        // nothing there yet to change.
        var path = pathElement.GetString();
        if (string.IsNullOrWhiteSpace(path))
        {
            return false;
        }

        string resolved;
        try
        {
            resolved = Path.GetFullPath(path);
        }
        catch
        {
            return false;
        }

        return !File.Exists(resolved) && !Directory.Exists(resolved);
    }
}
