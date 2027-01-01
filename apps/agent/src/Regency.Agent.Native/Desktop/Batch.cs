using System.Text.Json;

namespace Regency.Agent.Native;

public sealed partial class Desktop
{
    private readonly object _actions = new();

    public object Act(string tool, JsonElement args, Func<bool> available, CancellationToken token)
    {
        if (!Monitor.TryEnter(_actions)) throw new DesktopError("E_DEVICE_BUSY");
        try
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(token);
            timeout.CancelAfter(Math.Clamp(Num(args, "timeout_ms", 120000), 1, 180000));
            var ct = timeout.Token;
            var working = GetForegroundWindow();
            if (tool == "native_call")
            {
                tool = Str(args, "action") ?? throw new DesktopError("E_BAD_ARGS");
                args = Field(args, "arguments");
                if (tool.Contains("batch") && tool != "semantic_batch") throw new DesktopError("E_BAD_ARGS");
            }
            if (tool is not ("native_batch" or "desktop_batch" or "semantic_batch"))
                return Step(tool, args, ref working, available, ct);

            var semantic = tool == "semantic_batch";
            var steps = Field(args, "steps");
            if (steps.ValueKind != JsonValueKind.Array || steps.GetArrayLength() < 1 || steps.GetArrayLength() > (semantic ? 20 : 100))
                throw new DesktopError("E_BAD_ARGS");
            var results = new List<object>();
            var target = semantic ? Target(args) : null;
            var bytes = 0;
            foreach (var step in steps.EnumerateArray())
            {
                ct.ThrowIfCancellationRequested();
                if (!available()) throw new DesktopError("E_NO_INTERACTIVE_SESSION");
                try
                {
                    var action = Str(step, "action") ?? Str(step, "type") ?? throw new DesktopError("E_BAD_ARGS");
                    var fields = Field(step, "arguments").ValueKind == JsonValueKind.Object ? Field(step, "arguments") : step;
                    object value;
                    if (target != null)
                    {
                        Guard((nint)target.hwnd, false);
                        Semantic(target, fields, action, available, ct);
                        value = new { applied = true };
                    }
                    else
                    {
                        if (Str(args, "coords") is { } coords && Str(fields, "coords") is null && action is "mouse" or "scroll")
                        {
                            var data = fields.Deserialize<Dictionary<string, object>>()!;
                            data["coords"] = coords;
                            fields = JsonSerializer.SerializeToElement(data);
                        }
                        value = Step(action, fields, ref working, available, ct);
                    }
                    bytes += JsonSerializer.SerializeToUtf8Bytes(value).Length;
                    if (bytes > 1200000) throw new DesktopError("E_RANGE_TOO_LARGE");
                    results.Add(new { ok = true, result = value });
                }
                catch (DesktopError error) when (Flag(args, "continue_on_error") &&
                    error.Message is not ("E_NO_INTERACTIVE_SESSION" or "E_FOCUS_LOST" or "E_RANGE_TOO_LARGE"))
                {
                    results.Add(new { ok = false, error = error.Message });
                }
            }
            if (tool != "desktop_batch") return new { results };
            if (!available()) throw new DesktopError("E_NO_INTERACTIVE_SESSION");
            var final = JsonSerializer.SerializeToElement(Capture(Field(args, "screenshot"), null, false, ct))
                .Deserialize<Dictionary<string, object>>()!;
            final["results"] = results;
            return final;
        }
        catch (OperationCanceledException) when (!token.IsCancellationRequested)
        {
            throw new DesktopError("E_TIMEOUT");
        }
        finally { Monitor.Exit(_actions); }
    }

    private object Step(string tool, JsonElement args, ref nint working, Func<bool> available, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        if (!available()) throw new DesktopError("E_NO_INTERACTIVE_SESSION");
        switch (tool)
        {
            case "ping": return new { pong = true };
            case "session_state": return new { locked = false, native_input = true };
            case "desktop_context": case "foreground": return Target(default);
            case "sleep": Pause(Num(args, "ms", 100), ct); return new { slept = true };
            case "launch": case "launch_app": return Launch(args);
            case "clipboard_set":
                var text = Str(args, "text") ?? throw new DesktopError("E_BAD_ARGS");
                if (text.Length == 0) Clipboard.Clear(); else Clipboard.SetText(text);
                return new { written = true };
            case "clipboard_get": case "screenshot": case "list_windows": case "foreground_window":
            case "ui_tree": case "ui_find": case "semantic_snapshot": case "wait_window":
                return Observe(tool, args, ct);
            case "ui_type": case "ui_click":
                var title = Str(args, tool == "ui_type" ? "target" : "window") ?? throw new DesktopError("E_BAD_ARGS");
                working = (nint)Target(JsonSerializer.SerializeToElement(new { titleContains = title })).hwnd;
                break;
            case "focus_window": case "ui_invoke": case "ui_set_value": case "click_preview": case "close_window":
                if (Targeted(args)) working = (nint)Target(args).hwnd;
                break;
            case "hotkey": case "mouse": case "scroll": case "type_text": break;
            default: throw new DesktopError("E_BAD_ARGS");
        }
        var ignore = Flag(args, "ignore_user_activity");
        var restored = Guard(working, ignore);
        var window = Target(default);
        ct.ThrowIfCancellationRequested();
        if (!available()) throw new DesktopError("E_NO_INTERACTIVE_SESSION");
        if (window.hwnd != working) throw new DesktopError("E_FOCUS_LOST");
        if (GetForegroundWindow() != working) throw new DesktopError("E_FOCUS_LOST");
        switch (tool)
        {
            case "close_window":
                if (!PostMessageW(working, 0x10, 0, 0)) throw new DesktopError("E_WINDOW_NOT_FOUND");
                break;
            case "ui_invoke": case "ui_set_value": Semantic(window, args, tool, available, ct); break;
            case "ui_click":
                if (Str(args, "element") is { } element)
                    Semantic(window, JsonSerializer.SerializeToElement(new { name = element }), "invoke", available, ct);
                else
                {
                    var coords = Field(args, "coords");
                    var point = new Point(Num(coords, "x", int.MinValue), Num(coords, "y", int.MinValue));
                    if (!window.bounds.Contains(point)) throw new DesktopError("E_BAD_ARGS");
                    Mouse(point, default);
                }
                break;
            case "hotkey": Hotkey(Str(args, "combo") ?? throw new DesktopError("E_BAD_ARGS")); break;
            case "ui_type": case "type_text":
                TypeText(Str(args, "text") ?? "", Num(args, "delayMs"), working, ignore, available, ct);
                break;
            case "click_preview": case "mouse": case "scroll":
                Mouse(Map(args, window, tool == "click_preview", tool == "scroll"), args, tool == "scroll");
                break;
        }
        if (Flag(args, "observe") || tool == "focus_window")
        {
            Pause(Num(args, "settle_ms", Num(args, "settleMs", 150)), ct);
            if (!available()) throw new DesktopError("E_NO_INTERACTIVE_SESSION");
            if (Flag(args, "observe")) return Capture(default, null, false, ct);
        }
        return new { applied = true, foreground_restored = restored, hwnd = working.ToInt64() };
    }
}
