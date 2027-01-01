using System.Text.Json;

namespace Regency.Agent.Native;

public sealed partial class Desktop
{
    private static Input Key(ushort code, bool up, bool unicode = false) => new()
    {
        Type = 1,
        Data = new Payload { Key = new KeyInput
        {
            Code = unicode ? (ushort)0 : code, Scan = unicode ? code : (ushort)0,
            Flags = (up ? 2u : 0u) | (unicode ? 4u : 0u),
        } },
    };

    private void Hotkey(string combo)
    {
        var keys = combo.Split('+', StringSplitOptions.TrimEntries).Select(part =>
        {
            var key = part.ToUpperInvariant() switch
            {
                "CTRL" or "CONTROL" => Keys.ControlKey, "SHIFT" => Keys.ShiftKey, "ALT" => Keys.Menu,
                "WIN" => Keys.LWin, "ESC" => Keys.Escape, "DEL" => Keys.Delete, "BACKSPACE" => Keys.Back,
                _ when part.Length == 1 && char.IsAsciiDigit(part[0]) => (Keys)part[0],
                _ when Enum.TryParse<Keys>(part, true, out var k) && Enum.IsDefined(k) => k,
                _ => throw new DesktopError("E_BAD_ARGS"),
            };
            if ((int)key is <= 0 or > 254) throw new DesktopError("E_BAD_ARGS");
            return (ushort)key;
        }).ToArray();
        if (keys.Length > 8) throw new DesktopError("E_BAD_ARGS");
        Send(keys.Select(k => Key(k, false)).Concat(keys.Reverse().Select(k => Key(k, true))).ToArray());
    }

    private void TypeText(string text, int delay, nint hwnd, bool ignore, Func<bool> available, CancellationToken ct)
    {
        if (text.Length == 0) throw new DesktopError("E_BAD_ARGS");
        foreach (var chars in text.Chunk(delay > 0 ? 1 : 128))
        {
            ct.ThrowIfCancellationRequested();
            if (!available()) throw new DesktopError("E_NO_INTERACTIVE_SESSION");
            if (GetForegroundWindow() != hwnd) throw new DesktopError("E_FOCUS_LOST");
            Guard(hwnd, ignore);
            Send(chars.SelectMany(c => new[] { Key(c, false, true), Key(c, true, true) }).ToArray());
            if (delay > 0) Pause(delay, ct);
        }
    }
}
