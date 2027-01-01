using System.Diagnostics;
using System.Text.Json;

namespace Regency.Agent.Core.Tools;

public sealed partial class ToolDispatcher
{
    // D31: only acknowledge the journal reservation. The server owns these records.
    private static readonly string[] AccountTools = ["list_devices", "checkpoint_save", "checkpoint_get",
        "checkpoint_list", "device_lock_status", "acquire_device_lock", "release_device_lock"];

    private static Task<ToolOutcome> Done(object result, Stopwatch timer) =>
        Task.FromResult(new ToolOutcome(true, result, null, null, timer.ElapsedMilliseconds));

    private static object SessionState()
    {
        var available = Channel.InteractiveSession.IsAvailable(out var desktop);
        return new { locked = !available, desktop, native_input = available };
    }

    private static bool BridgeTarget(string name) =>
        name is not ("windows_admin" or "windows_admin_status" or "call_device_tool" or "computer") &&
        !name.StartsWith("computer_", StringComparison.Ordinal) && !AccountTools.Contains(name);

    private Task<ToolOutcome> CallDeviceTool(JsonElement args, string action, Stopwatch timer, CancellationToken ct)
    {
        var name = RequiredString(args, "tool");
        if (name is null || !BridgeTarget(name) || !_handlers.TryGetValue(name, out var handler) ||
            !ToolCatalogue.All[name].Implemented)
            return Task.FromResult(ToolOutcome.Failed("E_UNKNOWN_TOOL", "Unavailable device tool.", timer.ElapsedMilliseconds));
        var nested = args.TryGetProperty("arguments", out var value) ? value : JsonSerializer.SerializeToElement(new { });
        if (nested.ValueKind != JsonValueKind.Object)
            return Task.FromResult(ToolOutcome.Failed("E_BAD_ARGS", "Expected arguments.", timer.ElapsedMilliseconds));
        if (System.Text.Encoding.UTF8.GetByteCount(nested.GetRawText()) > ToolCatalogue.All[name].MaxPayloadBytes)
            return Task.FromResult(ToolOutcome.Failed("E_RANGE_TOO_LARGE", "Arguments exceed limit.", timer.ElapsedMilliseconds));
        // The enclosing control call has already reserved this action id.
        return handler(nested, action, timer, ct);
    }

    private async Task<ToolOutcome> BridgeStart(JsonElement args, string action, Stopwatch timer, CancellationToken ct)
    {
        var start = Sessions.Start(null, [], RequiredString(args, "command"), OptionalString(args, "shell"),
            _fs.Roots[0], true, false);
        if (start.Session is not { } session)
            return ToolOutcome.Failed(start.ErrorCode!, Describe(start.ErrorCode), timer.ElapsedMilliseconds);
        var timeout = Math.Clamp(OptionalInt(args, "timeout_ms") ?? 0, 0, 120000);
        var chunk = Sessions.Read(session.SessionId, 0).Chunk;
        while (chunk is { Running: true, Text.Length: 0 } && timer.ElapsedMilliseconds < timeout)
        {
            await Task.Delay(20, ct);
            chunk = Sessions.Read(session.SessionId, 0).Chunk;
        }
        return await Done(new { pid = session.Pid, session_id = session.SessionId, text = chunk?.Text,
            stderr = chunk?.Stderr, running = chunk?.Running, duration_ms = timer.ElapsedMilliseconds }, timer);
    }

    private async Task<ToolOutcome> BridgeOutput(JsonElement args, bool write, Stopwatch timer, CancellationToken ct)
    {
        var pid = OptionalInt(args, "pid");
        var matches = Sessions.List().Where(s => s.Pid == pid).ToArray();
        if (matches.Length != 1) return ToolOutcome.Failed("E_NOT_FOUND", "No unique session.", timer.ElapsedMilliseconds);
        var id = matches[0].SessionId;
        var offset = OptionalLong(args, "offset") ?? 0;
        var length = OptionalLong(args, "length") ?? int.MaxValue;
        if (offset < 0 || length < 1) return ToolOutcome.Failed("E_BAD_ARGS", "Invalid range.", timer.ElapsedMilliseconds);
        if (write)
        {
            var input = RequiredString(args, "input");
            if (input is null) return ToolOutcome.Failed("E_BAD_ARGS", "Missing input.", timer.ElapsedMilliseconds);
            offset = Sessions.Read(id, 0).Chunk?.NextOffset ?? 0;
            if (Sessions.Write(id, input) is { } code) return ToolOutcome.Failed(code, Describe(code), timer.ElapsedMilliseconds);
        }
        var timeout = Math.Clamp(OptionalInt(args, "timeout_ms") ?? (write ? 1000 : 0), 0, 120000);
        while (true)
        {
            var chunk = Sessions.Read(id, offset).Chunk;
            if (chunk is null) return ToolOutcome.Failed("E_NOT_FOUND", "Session ended.", timer.ElapsedMilliseconds);
            var ready = chunk.Text.Length > 0 && (OptionalBool(args, "wait_for_prompt") != true ||
                chunk.Text.TrimEnd().EndsWith('>') || chunk.Text.TrimEnd().EndsWith('$'));
            if (!chunk.Running || ready || timer.ElapsedMilliseconds >= timeout)
            {
                var text = chunk.Text[..(int)Math.Min(length, chunk.Text.Length)];
                return await Done(new { pid, text, next_offset = chunk.NextOffset - chunk.Text.Length + text.Length,
                    stderr = chunk.Stderr, running = chunk.Running, truncated = chunk.Truncated, duration_ms = timer.ElapsedMilliseconds }, timer);
            }
            await Task.Delay(20, ct);
        }
    }

    private Task<ToolOutcome> BridgeWrite(JsonElement args, string action, Stopwatch timer, CancellationToken ct)
    {
        var mode = OptionalString(args, "mode") ?? "rewrite";
        if (mode is not ("rewrite" or "append"))
            return Task.FromResult(ToolOutcome.Failed("E_BAD_ARGS", "Invalid mode.", timer.ElapsedMilliseconds));
        return WriteAsync(JsonSerializer.SerializeToElement(new { path = RequiredString(args, "path"),
            content = RequiredString(args, "content"), mode = mode == "rewrite" ? WriteMode.Overwrite : WriteMode.Append }), timer, ct);
    }

    private Task<ToolOutcome> BridgeRead(JsonElement args, string action, Stopwatch timer, CancellationToken ct)
    {
        var length = OptionalLong(args, "length");
        var offset = OptionalLong(args, "offset");
        if (OptionalBool(args, "isUrl") == true || args.TryGetProperty("sheet", out _) || args.TryGetProperty("range", out _)
            || length is < 1 || offset is < 0)
            return Task.FromResult(ToolOutcome.Failed("E_BAD_ARGS", "Expected a local byte range.", timer.ElapsedMilliseconds));
        return ReadAsync(JsonSerializer.SerializeToElement(new { path = RequiredString(args, "path"),
            offset = offset ?? (length.HasValue ? 0L : (long?)null), max_bytes = length ?? FsTools.MaxReadBytes }), timer, ct);
    }

    private async Task<ToolOutcome> BridgeReadMany(JsonElement args, string action, Stopwatch timer, CancellationToken ct)
    {
        if (!args.TryGetProperty("paths", out var paths) || paths.ValueKind != JsonValueKind.Array || paths.GetArrayLength() is < 1 or > 50)
            return ToolOutcome.Failed("E_BAD_ARGS", "Expected 1 to 50 paths.", timer.ElapsedMilliseconds);
        if (paths.GetArrayLength() > 8)
            return ToolOutcome.Failed("E_RANGE_TOO_LARGE", "Read up to eight files.", timer.ElapsedMilliseconds);
        var files = new List<object?>();
        var bytes = 12;
        foreach (var path in paths.EnumerateArray())
        {
            var read = await ReadAsync(JsonSerializer.SerializeToElement(new { path }), timer, ct);
            if (!read.Ok) return read;
            bytes += JsonSerializer.SerializeToUtf8Bytes(read.Result).Length + 1;
            if (bytes > 256 * 1024)
                return ToolOutcome.Failed("E_RANGE_TOO_LARGE", "Read fewer files.", timer.ElapsedMilliseconds);
            files.Add(read.Result);
        }
        return await Done(new { files }, timer);
    }
}
