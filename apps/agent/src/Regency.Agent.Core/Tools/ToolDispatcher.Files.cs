using System.Text.Json;

namespace Regency.Agent.Core.Tools;

/// <summary>
/// Phase 2a of the 89-tool plan: the nine filesystem tools that were defined but not dispatched.
/// Every handler here is the device's half only — the catalogue is the authority on the name, the
/// scope and the cap, and the server decided the call before it arrived. Nothing prompts a person
/// (D29); every mutation goes through the same journal path as the first eight.
/// </summary>
public sealed partial class ToolDispatcher
{
    private ToolOutcome FsStat(JsonElement args, System.Diagnostics.Stopwatch started)
    {
        var path = RequiredString(args, "path");
        if (path is null)
        {
            return ToolOutcome.Failed("E_BAD_ARGS", "fs_stat needs a path.", started.ElapsedMilliseconds);
        }

        var stat = _fs.Stat(path);
        if (!stat.Ok)
        {
            return ToolOutcome.Failed(stat.ErrorCode ?? "E_INTERNAL", Describe(stat.ErrorCode), started.ElapsedMilliseconds);
        }

        return new ToolOutcome(
            true,
            new
            {
                path = stat.Path,
                exists = stat.Exists,
                type = stat.IsDirectory ? "directory" : stat.Exists ? "file" : "missing",
                bytes = stat.Bytes,
                created_utc = stat.CreatedUtc,
                modified_utc = stat.ModifiedUtc,
            },
            null,
            null,
            started.ElapsedMilliseconds);
    }

    private async Task<ToolOutcome> FsReadTextAsync(
        JsonElement args,
        string actionId,
        System.Diagnostics.Stopwatch started,
        CancellationToken cancellationToken)
    {
        var path = RequiredString(args, "path");
        if (path is null)
        {
            return ToolOutcome.Failed("E_BAD_ARGS", "fs_read_text needs a path.", started.ElapsedMilliseconds);
        }

        var encoding = OptionalString(args, "encoding") ?? "utf8";
        var length = OptionalLong(args, "length");
        var offset = OptionalLong(args, "offset");
        var cap = length is null
            ? FsTools.MaxReadBytes
            : (int)Math.Clamp(length.Value, 1, FsTools.MaxReadBytes);
        cap = Math.Clamp(OptionalInt(args, "max_bytes") ?? cap, 1, FsTools.MaxReadBytes);

        var read = await _fs.ReadBytesAsync(path, cap, offset, cancellationToken).ConfigureAwait(false);
        if (!read.Ok || read.Bytes is null)
        {
            return ToolOutcome.Failed(read.ErrorCode ?? "E_INTERNAL", Describe(read.ErrorCode), started.ElapsedMilliseconds);
        }

        var from = offset ?? 0;
        var sha256 = read.Sha256 ?? string.Empty;

        if (string.Equals(encoding, "base64", StringComparison.OrdinalIgnoreCase))
        {
            return new ToolOutcome(
                true,
                new { path = read.Path, offset = from, bytes = read.Bytes.Length, total_bytes = read.TotalBytes, sha256, base64 = Convert.ToBase64String(read.Bytes) },
                null,
                null,
                started.ElapsedMilliseconds);
        }

        string content;
        try
        {
            content = new System.Text.UTF8Encoding(encoderShouldEmitUTF8Identifier: false, throwOnInvalidBytes: true)
                .GetString(read.Bytes);
        }
        catch (System.Text.DecoderFallbackException)
        {
            return ToolOutcome.Failed("E_NOT_TEXT", Describe("E_NOT_TEXT"), started.ElapsedMilliseconds);
        }

        return new ToolOutcome(
            true,
            new { path = read.Path, offset = from, bytes = read.Bytes.Length, total_bytes = read.TotalBytes, sha256, text = content },
            null,
            null,
            started.ElapsedMilliseconds);
    }

    private async Task<ToolOutcome> FsReadBinaryAsync(
        JsonElement args,
        string actionId,
        System.Diagnostics.Stopwatch started,
        CancellationToken cancellationToken)
    {
        var path = RequiredString(args, "path");
        if (path is null)
        {
            return ToolOutcome.Failed("E_BAD_ARGS", "fs_read_binary needs a path.", started.ElapsedMilliseconds);
        }

        var cap = Math.Clamp(OptionalInt(args, "max_bytes") ?? FsTools.MaxReadBytes, 1, FsTools.MaxReadBytes);

        var read = await _fs.ReadBytesAsync(path, cap, null, cancellationToken).ConfigureAwait(false);
        if (!read.Ok || read.Bytes is null)
        {
            return ToolOutcome.Failed(read.ErrorCode ?? "E_INTERNAL", Describe(read.ErrorCode), started.ElapsedMilliseconds);
        }

        return new ToolOutcome(
            true,
            new
            {
                path = read.Path,
                bytes = read.Bytes.Length,
                total_bytes = read.TotalBytes,
                sha256 = read.Sha256 ?? string.Empty,
                base64 = Convert.ToBase64String(read.Bytes),
            },
            null,
            null,
            started.ElapsedMilliseconds);
    }

    private async Task<ToolOutcome> FsWriteTextAsync(
        JsonElement args,
        string actionId,
        System.Diagnostics.Stopwatch started,
        CancellationToken cancellationToken)
    {
        var path = RequiredString(args, "path");
        var content = RequiredString(args, "text");

        if (path is null || content is null)
        {
            return ToolOutcome.Failed("E_BAD_ARGS", "fs_write_text needs a path and text.", started.ElapsedMilliseconds);
        }

        if (System.Text.Encoding.UTF8.GetByteCount(args.GetRawText()) > ToolCatalogue.All["fs_write_text"].MaxPayloadBytes)
        {
            return ToolOutcome.Failed("E_TOO_LARGE", "The write arguments exceed the limit.", started.ElapsedMilliseconds);
        }

        var append = OptionalBool(args, "append") ?? false;
        var mode = append ? WriteMode.Append : WriteMode.Overwrite;
        var createParents = OptionalBool(args, "create_parents") ?? false;

        // A parent that is not there is its own answer. The root check cannot resolve a path that
        // does not exist yet and would call it denied, which hides the real reason from the caller.
        var parent = Path.GetDirectoryName(Path.GetFullPath(path));
        if (!createParents && parent is not null && !Directory.Exists(parent))
        {
            return ToolOutcome.Failed("E_NOT_FOUND", Describe("E_NOT_FOUND"), started.ElapsedMilliseconds);
        }

        var written = await _fs
            .WriteAsync(path, content, mode, createParents, cancellationToken)
            .ConfigureAwait(false);

        if (!written.Ok)
        {
            return ToolOutcome.Failed(written.ErrorCode ?? "E_INTERNAL", Describe(written.ErrorCode), started.ElapsedMilliseconds);
        }

        return new ToolOutcome(
            true,
            new { path = written.Path, bytes = written.BytesWritten, append },
            null,
            null,
            started.ElapsedMilliseconds);
    }

    private async Task<ToolOutcome> FsWriteBinaryAsync(
        JsonElement args,
        string actionId,
        System.Diagnostics.Stopwatch started,
        CancellationToken cancellationToken)
    {
        var path = RequiredString(args, "path");
        var encoded = RequiredString(args, "base64");

        if (path is null || encoded is null)
        {
            return ToolOutcome.Failed("E_BAD_ARGS", "fs_write_binary needs a path and base64.", started.ElapsedMilliseconds);
        }

        if (System.Text.Encoding.UTF8.GetByteCount(args.GetRawText()) > ToolCatalogue.All["fs_write_binary"].MaxPayloadBytes)
        {
            return ToolOutcome.Failed("E_TOO_LARGE", "The write arguments exceed the limit.", started.ElapsedMilliseconds);
        }

        byte[] bytes;
        try
        {
            bytes = Convert.FromBase64String(encoded);
        }
        catch (FormatException)
        {
            return ToolOutcome.Failed("E_BAD_ARGS", "The base64 payload is not valid base64.", started.ElapsedMilliseconds);
        }

        var append = OptionalBool(args, "append") ?? false;
        var mode = append ? WriteMode.Append : WriteMode.Overwrite;
        var createParents = OptionalBool(args, "create_parents") ?? false;

        var parent = Path.GetDirectoryName(Path.GetFullPath(path));
        if (!createParents && parent is not null && !Directory.Exists(parent))
        {
            return ToolOutcome.Failed("E_NOT_FOUND", Describe("E_NOT_FOUND"), started.ElapsedMilliseconds);
        }

        var written = await _fs
            .WriteBytesAsync(path, bytes, mode, createParents, cancellationToken)
            .ConfigureAwait(false);

        if (!written.Ok)
        {
            return ToolOutcome.Failed(written.ErrorCode ?? "E_INTERNAL", Describe(written.ErrorCode), started.ElapsedMilliseconds);
        }

        return new ToolOutcome(
            true,
            new { path = written.Path, bytes = written.BytesWritten, append },
            null,
            null,
            started.ElapsedMilliseconds);
    }

    private ToolOutcome FsMkdir(JsonElement args, System.Diagnostics.Stopwatch started)
    {
        var path = RequiredString(args, "path");
        if (path is null)
        {
            return ToolOutcome.Failed("E_BAD_ARGS", "fs_mkdir needs a path.", started.ElapsedMilliseconds);
        }

        var error = _fs.Mkdir(path, OptionalBool(args, "recursive") ?? false);
        return error is null
            ? new ToolOutcome(true, new { path, created = true }, null, null, started.ElapsedMilliseconds)
            : ToolOutcome.Failed(error, Describe(error), started.ElapsedMilliseconds);
    }

    private ToolOutcome FsCopy(JsonElement args, System.Diagnostics.Stopwatch started, CancellationToken token)
    {
        var path = RequiredString(args, "path");
        var destination = RequiredString(args, "destination");

        if (string.IsNullOrWhiteSpace(path) || string.IsNullOrWhiteSpace(destination))
        {
            return ToolOutcome.Failed("E_BAD_ARGS", "fs_copy needs a path and destination.", started.ElapsedMilliseconds);
        }

        var error = _fs.Copy(
            path,
            destination,
            OptionalBool(args, "recursive") ?? false,
            OptionalBool(args, "force") ?? false,
            OptionalBool(args, "create_parents") ?? false,
            token);

        return error is null
            ? new ToolOutcome(true, new { copied = true }, null, null, started.ElapsedMilliseconds)
            : ToolOutcome.Failed(error, Describe(error), started.ElapsedMilliseconds);
    }

    private ToolOutcome FsRemove(JsonElement args, System.Diagnostics.Stopwatch started, CancellationToken token)
    {
        var path = RequiredString(args, "path");
        if (path is null)
        {
            return ToolOutcome.Failed("E_BAD_ARGS", "fs_remove needs a path.", started.ElapsedMilliseconds);
        }

        // `force` is accepted for parity with the baseline definition. Removal already goes to the
        // quarantine, which is the point: there is nothing a caller can add that makes it a raw
        // delete, so the flag changes no behaviour here.
        var removed = _fs.Delete(path, OptionalBool(args, "recursive") ?? false, _quarantineDirectory, token);

        if (!removed.Ok)
        {
            return ToolOutcome.Failed(removed.ErrorCode ?? "E_INTERNAL", Describe(removed.ErrorCode), started.ElapsedMilliseconds);
        }

        return new ToolOutcome(true, new { quarantined = true }, null, null, started.ElapsedMilliseconds);
    }

    private ToolOutcome FsSearch(JsonElement args, System.Diagnostics.Stopwatch started, CancellationToken token)
    {
        var root = RequiredString(args, "path");
        var query = RequiredString(args, "query");

        if (root is null || query is null)
        {
            return ToolOutcome.Failed("E_BAD_ARGS", "fs_search needs a path and a query.", started.ElapsedMilliseconds);
        }

        var maxResults = Math.Clamp(OptionalInt(args, "max_results") ?? 50, 1, 200);

        var result = _search.Search(root, query, "content", maxResults, token);

        if (!result.Ok)
        {
            return ToolOutcome.Failed(result.ErrorCode ?? "E_INTERNAL", Describe(result.ErrorCode), result.ElapsedMs);
        }

        return new ToolOutcome(
            true,
            new
            {
                path = root,
                query,
                max_depth = OptionalInt(args, "max_depth"),
                include_dirs = OptionalBool(args, "include_dirs") ?? false,
                results = result.Hits.Select(hit => new
                {
                    path = hit.Path,
                    name = hit.Name,
                    bytes = hit.Bytes,
                    line = hit.Line,
                    excerpt = hit.Excerpt,
                }),
                truncated = result.Truncated,
                elapsed_ms = result.ElapsedMs,
            },
            null,
            null,
            started.ElapsedMilliseconds);
    }
}
