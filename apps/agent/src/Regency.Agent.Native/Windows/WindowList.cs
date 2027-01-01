using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;

namespace Regency.Agent.Native;

public sealed class DesktopError(string code) : Exception(code);

public sealed partial class Desktop
{
    private readonly ObservationStore _frames = new();
    private record Window(long hwnd, int pid, string title, string process, Rectangle bounds);
    private delegate bool Visitor(nint hwnd, nint state);
    [DllImport("user32")] private static extern bool EnumWindows(Visitor visit, nint state);
    [DllImport("user32")] private static extern bool IsWindowVisible(nint hwnd);
    [DllImport("user32")] private static extern nint GetForegroundWindow();
    [DllImport("user32")] private static extern uint GetWindowThreadProcessId(nint hwnd, out int pid);
    [DllImport("user32", CharSet = CharSet.Unicode)] private static extern int GetWindowText(nint hwnd, StringBuilder text, int length);
    [DllImport("user32")] private static extern bool GetWindowRect(nint hwnd, out Rect rect);
    [StructLayout(LayoutKind.Sequential)] private struct Rect { public int Left, Top, Right, Bottom; }

    private static JsonElement Field(JsonElement a, string key) =>
        a.ValueKind == JsonValueKind.Object && a.TryGetProperty(key, out var field) ? field : default;
    private static string? Str(JsonElement a, string key) =>
        Field(a, key) is { ValueKind: JsonValueKind.String } field ? field.GetString() : null;
    private static int Num(JsonElement a, string key, int fallback = 0) =>
        Field(a, key) is { ValueKind: JsonValueKind.Number } field && field.TryGetInt32(out var value) ? value : fallback;
    private static bool Flag(JsonElement a, string key, bool fallback = false) =>
        Field(a, key).ValueKind switch { JsonValueKind.True => true, JsonValueKind.False => false, _ => fallback };
    private static bool Matches(string actual, string? expected) =>
        expected == null || string.Equals(actual, expected, StringComparison.OrdinalIgnoreCase);
    private static bool Targeted(JsonElement a) => new[] { "hwnd", "pid", "title", "titleContains" }
        .Any(key => Field(a, key).ValueKind != JsonValueKind.Undefined);

    private static List<Window> Windows(JsonElement a, bool foreground = false)
    {
        var result = new List<Window>();
        var active = GetForegroundWindow();
        EnumWindows((hwnd, _) =>
        {
            if (foreground && hwnd != active || Flag(a, "visibleOnly", true) && !IsWindowVisible(hwnd)) return true;
            if (Field(a, "hwnd") is { ValueKind: JsonValueKind.Number } h && h.GetDouble() != hwnd.ToInt64()) return true;
            GetWindowThreadProcessId(hwnd, out var pid);
            if (Field(a, "pid").ValueKind != JsonValueKind.Undefined && Num(a, "pid") != pid) return true;
            var text = new StringBuilder(1024);
            GetWindowText(hwnd, text, text.Capacity);
            var title = text.ToString();
            if (!Matches(title, Str(a, "title")) || !title.Contains(Str(a, "titleContains") ?? "", StringComparison.OrdinalIgnoreCase)
                || !GetWindowRect(hwnd, out var r)) return true;
            string process = "";
            try { using var p = Process.GetProcessById(pid); process = p.ProcessName; }
            catch (Exception e) when (e is ArgumentException or InvalidOperationException or System.ComponentModel.Win32Exception) { }
            result.Add(new Window(hwnd, pid, title, process, Rectangle.FromLTRB(r.Left, r.Top, r.Right, r.Bottom)));
            return result.Count < 500;
        }, 0);
        return result;
    }

    private static Window Target(JsonElement args)
    {
        var window = Windows(args, !Targeted(args)).FirstOrDefault() ?? throw new DesktopError("E_WINDOW_NOT_FOUND");
        if (Flag(args, "requireForeground") && window.hwnd != GetForegroundWindow()) throw new DesktopError("E_FOCUS_LOST");
        return window;
    }

    private static Window WaitWindow(JsonElement args, CancellationToken ct)
    {
        var timeout = Math.Clamp(Num(args, "timeoutMs", 5000), 100, 180000);
        var clock = Stopwatch.StartNew();
        do
        {
            ct.ThrowIfCancellationRequested();
            if (Windows(args).FirstOrDefault() is { } window) return window;
            ct.WaitHandle.WaitOne(Math.Min(Math.Clamp(Num(args, "pollMs", 100), 20, 5000), Math.Max(0, timeout - (int)clock.ElapsedMilliseconds)));
        } while (clock.ElapsedMilliseconds < timeout);
        throw new DesktopError("E_WINDOW_NOT_FOUND");
    }

    public object Observe(string tool, JsonElement args, CancellationToken ct) => tool switch
    {
        "list_windows" => new { windows = Windows(args) },
        "foreground_window" => Target(default),
        "wait_window" => WaitWindow(args, ct),
        "clipboard_get" => new { text = ClipboardText.Read() },
        "screenshot" => Capture(args, Targeted(args) || Flag(args, "window") ? Target(args) : null, false, ct),
        "observe_desktop" => Capture(args, Target(args), true, ct),
        "ui_tree" or "ui_find" or "semantic_snapshot" => Snapshot(Target(args), args, tool == "ui_find", ct),
        _ => throw new DesktopError("E_UNKNOWN_TOOL"),
    };
}
