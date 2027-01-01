using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text.Json;

namespace Regency.Agent.Native;

public sealed partial class Desktop
{
    [DllImport("user32")] private static extern uint GetDpiForWindow(nint hwnd);
    private record GuardFrame(Guid Id, Window Window, int Width, int Height, uint Dpi, string Hash, long Time);
    private GuardFrame? _guard;

    private static string Fingerprint(Bitmap image)
    {
        using var stream = new MemoryStream();
        image.Save(stream, ImageFormat.Png);
        return Convert.ToHexString(SHA256.HashData(stream.GetBuffer().AsSpan(0, (int)stream.Length)));
    }

    public object Guarded(string action, JsonElement args, Func<bool> available, CancellationToken ct)
    {
        if (!Monitor.TryEnter(_actions)) throw new DesktopError("E_DEVICE_BUSY");
        try
        {
            if (!available()) throw new DesktopError("E_NO_INTERACTIVE_SESSION");
            if (action == "observe")
            {
                _guard = null;
                return Capture(args, Target(default), true, ct, true);
            }
            var frame = _guard;
            if (frame == null || !Guid.TryParse(Str(args, "observation_id"), out var id) || id != frame.Id)
                throw new DesktopError("E_TARGET_GONE");
            _guard = null;
            var window = frame.Window;
            var hwnd = (nint)window.hwnd;
            void Check()
            {
                ct.ThrowIfCancellationRequested();
                if (!available() || Environment.TickCount64 - frame.Time >= 20000 ||
                    GetForegroundWindow() != hwnd || GetDpiForWindow(hwnd) != frame.Dpi || Target(default) != window ||
                    !window.title.Contains(Str(args, "verify_title_contains") ?? "", StringComparison.OrdinalIgnoreCase))
                    throw new DesktopError("E_TARGET_GONE");
                Guard(hwnd, false);
            }
            Check();
            if ((string)Capture(default, window, false, ct, true) != frame.Hash) throw new DesktopError("E_TARGET_GONE");
            Check();

            void Exact(JsonElement step, string verb)
            {
                var selector = Field(step, "selector");
                if (selector.ValueKind != JsonValueKind.Object) selector = step;
                var expect = Field(step, "expect");
                if (verb != "assert" && (expect.ValueKind != JsonValueKind.Object ||
                    new[] { "name", "automationId", "className", "controlType" }.All(k => string.IsNullOrEmpty(Str(expect, k)))))
                    throw new DesktopError("E_BAD_ARGS");
                if (verb == "set" && Str(step, "value") is { } value)
                {
                    var fields = selector.Deserialize<Dictionary<string, object>>()!;
                    fields["value"] = value;
                    selector = JsonSerializer.SerializeToElement(fields);
                }
                Semantic(window, selector, verb, available, ct, true);
                if (verb != "assert")
                {
                    Check();
                    Semantic(window, expect, "assert", available, ct, true);
                }
            }
            switch (action)
            {
                case "execute" when Field(args, "selector").ValueKind == JsonValueKind.Object:
                case "invoke": Exact(args, "invoke"); break;
                case "set_value": Exact(args, "set"); break;
                case "batch":
                    var steps = Field(args, "steps");
                    if (steps.ValueKind != JsonValueKind.Array || steps.GetArrayLength() is < 1 or > 20)
                        throw new DesktopError("E_BAD_ARGS");
                    foreach (var step in steps.EnumerateArray())
                    {
                        Check();
                        var verb = Str(step, "action") ?? Str(step, "type");
                        if (verb is not ("assert" or "invoke" or "set")) throw new DesktopError("E_BAD_ARGS");
                        Exact(step, verb);
                    }
                    break;
                case "execute" when Flag(args, "allow_pixel_fallback"):
                case "click": case "scroll":
                    Mouse(PixelMap(window.bounds, Num(args, "x", -1), Num(args, "y", -1), frame.Width, frame.Height),
                        args, action == "scroll");
                    break;
                case "type": TypeText(Str(args, "text") ?? "", Num(args, "delay_ms"), hwnd, false, available, ct); break;
                case "key": Hotkey(Str(args, "combo") ?? throw new DesktopError("E_BAD_ARGS")); break;
                default: throw new DesktopError("E_BAD_ARGS");
            }
            return new { applied = true };
        }
        finally { Monitor.Exit(_actions); }
    }
}
