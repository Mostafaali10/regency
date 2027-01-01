using System.Windows.Automation;
using System.Text.Json;

namespace Regency.Agent.Native;

public sealed partial class Desktop
{
    private void Semantic(Window window, JsonElement args, string action, Func<bool> available, CancellationToken ct)
    {
        if (new[] { "name", "nameContains", "automationId", "controlType", "className" }
            .All(k => string.IsNullOrEmpty(Str(args, k)))) throw new DesktopError("E_BAD_ARGS");
        var root = AutomationElement.FromHandle((nint)window.hwnd);
        var element = Walk(root, 0, ct).Take(3000).Select(x => x.Element)
            .FirstOrDefault(e => Filter(e.Current, args)) ?? throw new DesktopError("E_ELEMENT_NOT_FOUND");
        var info = element.Current;
        if (!available()) throw new DesktopError("E_NO_INTERACTIVE_SESSION");
        if (GetForegroundWindow() != window.hwnd) throw new DesktopError("E_FOCUS_LOST");
        if (action == "assert")
        {
            if (Str(args, "value") is { } expected && (!element.TryGetCurrentPattern(ValuePattern.Pattern, out var pattern)
                || ((ValuePattern)pattern).Current.Value != expected)) throw new DesktopError("E_ELEMENT_NOT_FOUND");
            return;
        }
        if (!info.IsEnabled) throw new DesktopError("E_TARGET_GONE");
        if (action is "ui_set_value" or "set")
        {
            var value = Str(args, "value") ?? throw new DesktopError("E_BAD_ARGS");
            if (element.TryGetCurrentPattern(ValuePattern.Pattern, out var pattern))
            {
                var field = (ValuePattern)pattern;
                if (field.Current.IsReadOnly) throw new DesktopError("E_BAD_ARGS");
                field.SetValue(value);
                if (field.Current.Value != value) throw new DesktopError("E_TARGET_GONE");
            }
            else
            {
                element.SetFocus();
                if (!element.Current.HasKeyboardFocus || GetForegroundWindow() != window.hwnd) throw new DesktopError("E_FOCUS_LOST");
                Hotkey("Ctrl+A");
                if (value.Length == 0) Hotkey("Delete");
                else TypeText(value, 0, (nint)window.hwnd, false, available, ct);
            }
        }
        else if (action is "invoke" or "ui_invoke")
        {
            if (element.TryGetCurrentPattern(InvokePattern.Pattern, out var invoke)) ((InvokePattern)invoke).Invoke();
            else
            {
                var rect = info.BoundingRectangle;
                if (rect.IsEmpty || info.IsOffscreen) throw new DesktopError("E_TARGET_GONE");
                var point = new Point((int)(rect.X + rect.Width / 2), (int)(rect.Y + rect.Height / 2));
                if (!window.bounds.Contains(point)) throw new DesktopError("E_TARGET_GONE");
                Mouse(point, default);
            }
        }
        else throw new DesktopError("E_BAD_ARGS");
    }
}
