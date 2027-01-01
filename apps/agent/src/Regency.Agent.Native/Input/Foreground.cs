using System.Runtime.InteropServices;
using System.Text.Json;

namespace Regency.Agent.Native;

public sealed partial class Desktop
{
    [DllImport("user32")] private static extern bool SetForegroundWindow(nint hwnd);
    [DllImport("user32")] private static extern bool IsWindow(nint hwnd);
    [DllImport("user32")] private static extern bool GetLastInputInfo(ref LastInput info);
    [DllImport("user32")] private static extern bool PostMessageW(nint hwnd, uint message, nint w, nint l);
    [StructLayout(LayoutKind.Sequential)] private struct LastInput { public uint Size, Time; }

    private uint _ownInput;
    private static uint InputTime()
    {
        var info = new LastInput { Size = 8 };
        if (!GetLastInputInfo(ref info)) throw new DesktopError("E_FOCUS_LOST");
        return info.Time;
    }

    private bool Guard(nint hwnd, bool ignore)
    {
        if (!IsWindow(hwnd)) throw new DesktopError("E_WINDOW_NOT_FOUND");
        var last = InputTime();
        if (!ignore && last != _ownInput && unchecked((uint)Environment.TickCount - last) < 750)
            throw new DesktopError("E_FOCUS_LOST");
        if (GetForegroundWindow() == hwnd) return false;
        if (!SetForegroundWindow(hwnd) || GetForegroundWindow() != hwnd) throw new DesktopError("E_FOCUS_LOST");
        return true;
    }

    private static void Pause(int ms, CancellationToken ct)
    {
        ct.WaitHandle.WaitOne(Math.Clamp(ms, 0, 120000));
        ct.ThrowIfCancellationRequested();
    }
}
