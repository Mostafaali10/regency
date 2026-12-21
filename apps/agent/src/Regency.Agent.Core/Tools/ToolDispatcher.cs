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

    public ToolDispatcher(FsTools fs)
    {
        _fs = fs ?? throw new ArgumentNullException(nameof(fs));
    }

    public async Task<ToolOutcome> ExecuteAsync(string tool, JsonElement args, CancellationToken cancellationToken)
    {
        var started = System.Diagnostics.Stopwatch.StartNew();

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
            throw;
        }
        catch (Exception error)
        {
            // The message stays here. A .NET exception message carries full local paths, and the
            // protocol is not the place to send a person's directory layout to the server.
            System.Diagnostics.Debug.WriteLine($"{tool} failed: {error}");
            return ToolOutcome.Failed("E_INTERNAL", "The tool failed on this machine.", started.ElapsedMilliseconds);
        }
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
