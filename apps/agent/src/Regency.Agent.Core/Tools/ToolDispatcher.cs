using System.Text.Json;

namespace Regency.Agent.Core.Tools;

/// <summary>What one tool call produced, in the shape the protocol's ResponsePayload expects.</summary>
public sealed record ToolOutcome(bool Ok, object? Result, string? ErrorCode, string? ErrorMessage, long ElapsedMs)
{
    public static ToolOutcome Failed(string code, string message, long elapsedMs) =>
        new(false, null, code, message, elapsedMs);
}

/// <summary>
/// Runs one tool call on this machine.
///
/// The catalogue lives in packages/mcp-tools (TypeScript) and is the authority on which tools
/// exist, their scopes and their caps. This class is the device's half: it refuses anything it
/// does not implement rather than guessing, and it re-checks the caps itself, because the server
/// is not the only thing that can send a request down a socket.
///
/// Only the read-only tools are wired here. fs_write, fs_delete and run_command change the machine
/// and need the local approval window (P4); until that exists they answer E_APPROVAL_REQUIRED
/// instead of running on the server's word alone.
/// </summary>
public sealed class ToolDispatcher
{
    private readonly FsTools _fs;

    private readonly Regency.Agent.Journal.ActionJournal? _journal;

    public ToolDispatcher(FsTools fs, Regency.Agent.Journal.ActionJournal? journal = null)
    {
        _fs = fs ?? throw new ArgumentNullException(nameof(fs));
        _journal = journal;
    }

    /// <summary>Tools that change the machine, and therefore have to be journaled before they run.</summary>
    private static bool ChangesTheMachine(string tool) => tool is "fs_write" or "fs_delete" or "run_command";

    public async Task<ToolOutcome> ExecuteAsync(
        string tool,
        JsonElement args,
        string actionId,
        CancellationToken cancellationToken)
    {
        var started = System.Diagnostics.Stopwatch.StartNew();

        // Reserve first, and let a refusal stop the call. The reservation is the proof that this
        // action id had not already run, and it reaches the disk before anything is touched: a
        // process that dies mid-action leaves a Failed entry, never a silent replay.
        var reserved = false;

        if (ChangesTheMachine(tool))
        {
            if (_journal is null)
            {
                return ToolOutcome.Failed("E_NO_JOURNAL", "This agent has no action journal; refusing to change the machine.", 0);
            }

            try
            {
                // The fingerprint records which tool with which arguments used this id, so an
                // entry can answer "was this the same call?", not only "did the id exist?".
                _journal.Reserve(actionId, $"{tool} {Fingerprint(args)}");
                reserved = true;
            }
            catch (InvalidOperationException error)
            {
                return ToolOutcome.Failed("E_ACTION_REPLAYED", error.Message, started.ElapsedMilliseconds);
            }
        }

        try
        {
            switch (tool)
            {
                case "fs_read":
                    return await ReadAsync(args, started, cancellationToken).ConfigureAwait(false);

                case "fs_list":
                    return List(args, started);

                case "get_system_info":
                    return SystemInfo(started);

                case "fs_write":
                case "fs_delete":
                case "run_command":
                    return ToolOutcome.Failed(
                        "E_APPROVAL_REQUIRED",
                        $"{tool} changes this machine and needs an approval on the device, which is not built yet.",
                        started.ElapsedMilliseconds);

                case "search_files":
                    return ToolOutcome.Failed(
                        "E_NOT_IMPLEMENTED",
                        "search_files is not wired on the device yet.",
                        started.ElapsedMilliseconds);

                default:
                    return ToolOutcome.Failed("E_UNKNOWN_TOOL", $"There is no tool named '{tool}'.", started.ElapsedMilliseconds);
            }
        }
        catch (OperationCanceledException)
        {
            if (reserved)
            {
                _journal?.Fail(actionId, "cancelled");
            }

            throw;
        }
        catch (Exception error)
        {
            // The message stays here. A .NET exception message carries full local paths, and the
            // protocol is not the place to send a person's directory layout to the server.
            System.Diagnostics.Debug.WriteLine($"{tool} failed: {error}");
            if (reserved)
            {
                _journal?.Fail(actionId, "exception");
            }

            return ToolOutcome.Failed("E_INTERNAL", "The tool failed on this machine.", started.ElapsedMilliseconds);
        }
        finally
        {
            // A call that got past the switch without a side effect still closes its reservation,
            // so the journal never keeps an entry open for a call that has ended.
            if (reserved && _journal?.Query(actionId)?.State == Regency.Agent.Journal.JournalState.InProgress)
            {
                _journal.Fail(actionId, "finished without a side effect");
            }
        }
    }

    /// <summary>A stable digest of the arguments, so an entry says which call it was.</summary>
    private static string Fingerprint(JsonElement args)
    {
        var raw = args.ValueKind == JsonValueKind.Undefined ? "{}" : args.GetRawText();
        var hash = System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(raw));
        return Convert.ToHexString(hash)[..16].ToLowerInvariant();
    }

    private async Task<ToolOutcome> ReadAsync(JsonElement args, System.Diagnostics.Stopwatch started, CancellationToken cancellationToken)
    {
        var path = RequiredString(args, "path");
        if (path is null)
        {
            return ToolOutcome.Failed("E_BAD_ARGS", "fs_read needs a path.", started.ElapsedMilliseconds);
        }

        var encoding = OptionalString(args, "encoding") ?? "utf8";
        // The cap is the device's, whatever the caller asked for.
        var maxBytes = Math.Clamp(OptionalInt(args, "max_bytes") ?? FsTools.MaxReadBytes, 1, FsTools.MaxReadBytes);

        var read = await _fs.ReadBytesAsync(path, maxBytes, cancellationToken).ConfigureAwait(false);

        if (!read.Ok || read.Bytes is null)
        {
            return ToolOutcome.Failed(read.ErrorCode ?? "E_INTERNAL", Describe(read.ErrorCode), started.ElapsedMilliseconds);
        }

        var sha256 = Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(read.Bytes)).ToLowerInvariant();

        if (encoding == "base64")
        {
            // The bytes, not a re-encoding of a decoded string: a PNG read as text is not a PNG.
            return new ToolOutcome(
                true,
                new { path = read.Path, bytes = read.Bytes.Length, sha256, base64 = Convert.ToBase64String(read.Bytes) },
                null,
                null,
                started.ElapsedMilliseconds);
        }

        string text;
        try
        {
            text = new System.Text.UTF8Encoding(encoderShouldEmitUTF8Identifier: false, throwOnInvalidBytes: true)
                .GetString(read.Bytes);
        }
        catch (System.Text.DecoderFallbackException)
        {
            return ToolOutcome.Failed("E_NOT_TEXT", Describe("E_NOT_TEXT"), started.ElapsedMilliseconds);
        }

        return new ToolOutcome(
            true,
            new { path = read.Path, bytes = read.Bytes.Length, sha256, text },
            null,
            null,
            started.ElapsedMilliseconds);
    }

    private ToolOutcome List(JsonElement args, System.Diagnostics.Stopwatch started)
    {
        var path = RequiredString(args, "path");
        if (path is null)
        {
            return ToolOutcome.Failed("E_BAD_ARGS", "fs_list needs a path.", started.ElapsedMilliseconds);
        }

        var limit = Math.Clamp(OptionalInt(args, "limit") ?? 200, 1, 500);

        if (!_fs.IsAllowed(path, out var resolved))
        {
            return ToolOutcome.Failed("E_PATH_DENIED", "That path is outside the allowed roots.", started.ElapsedMilliseconds);
        }

        if (!Directory.Exists(resolved))
        {
            return ToolOutcome.Failed("E_NOT_DIR", "That path is not a directory.", started.ElapsedMilliseconds);
        }

        var entries = new List<object>();
        var truncated = false;

        foreach (var entry in new DirectoryInfo(resolved).EnumerateFileSystemInfos())
        {
            if (entries.Count >= limit)
            {
                truncated = true;
                break;
            }

            entries.Add(new
            {
                name = entry.Name,
                dir = entry is DirectoryInfo,
                bytes = entry is FileInfo file ? file.Length : 0,
                modified = entry.LastWriteTimeUtc.ToString("O", System.Globalization.CultureInfo.InvariantCulture),
            });
        }

        return new ToolOutcome(true, new { path = resolved, entries, truncated }, null, null, started.ElapsedMilliseconds);
    }

    private static ToolOutcome SystemInfo(System.Diagnostics.Stopwatch started)
    {
        var result = new
        {
            host = Environment.MachineName,
            os = Environment.OSVersion.VersionString,
            arch = System.Runtime.InteropServices.RuntimeInformation.OSArchitecture.ToString(),
            runtime = Environment.Version.ToString(),
            processors = Environment.ProcessorCount,
            agent_running = true,
        };

        return new ToolOutcome(true, result, null, null, started.ElapsedMilliseconds);
    }

    private static string Describe(string? code) => code switch
    {
        "E_NOT_FOUND" => "That file does not exist.",
        "E_PATH_DENIED" => "That path is outside the allowed roots.",
        "E_RANGE_TOO_LARGE" => "That file is larger than the limit; ask for a narrower range.",
        "E_NOT_TEXT" => "That file is not UTF-8 text; ask for base64.",
        "E_FILE_CHANGED" => "The file changed while it was being read.",
        "E_FILE_UNREADABLE" => "The file could not be opened.",
        _ => "The read failed.",
    };

    private static string? RequiredString(JsonElement args, string name) =>
        args.ValueKind == JsonValueKind.Object && args.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String
            ? value.GetString()
            : null;

    private static string? OptionalString(JsonElement args, string name) => RequiredString(args, name);

    private static int? OptionalInt(JsonElement args, string name)
    {
        if (args.ValueKind != JsonValueKind.Object || !args.TryGetProperty(name, out var value))
        {
            return null;
        }

        return value.ValueKind == JsonValueKind.Number && value.TryGetInt32(out var number) ? number : null;
    }
}
