using System.Runtime.InteropServices;
using System.Text;

namespace Regency.Agent.Core.Channel;

/// <summary>Whether the current Windows session has an accessible input desktop.</summary>
public static class InteractiveSession
{
    private const uint DesktopReadObjects = 0x0001;
    private const int UserObjectName = 2;
    private const string LockedDesktop = "Winlogon";

    [DllImport("user32.dll", SetLastError = true)]
    private static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint desiredAccess);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool CloseDesktop(IntPtr desktop);

    [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool GetUserObjectInformation(
        IntPtr handle,
        int index,
        StringBuilder info,
        int length,
        out int needed);

    private static bool LockScreenIsUp(int sessionId)
    {
        try
        {
            foreach (var process in System.Diagnostics.Process.GetProcessesByName("LogonUI"))
            {
                using (process)
                {
                    if (process.SessionId == sessionId)
                    {
                        return true;
                    }
                }
            }
        }
        catch (Exception)
        {
            // Fall back to probing the input desktop.
        }

        return false;
    }

    /// <summary>True when a window opened now would be seen and could be clicked.</summary>
    public static bool IsAvailable() => IsAvailable(out _);

    internal static bool IsAvailable(out string? desktopName)
    {
        desktopName = null;
        if (!Environment.UserInteractive)
        {
            return false;
        }

        var sessionId = -1;
        try
        {
            sessionId = System.Diagnostics.Process.GetCurrentProcess().SessionId;
        }
        catch (Exception)
        {
            return false;
        }

        // Session 0 is where a service runs: no person, no desktop to ask on.
        if (sessionId == 0)
        {
            return false;
        }

        // Measured on Windows 11: OpenInputDesktop keeps returning the default desktop
        // while Windows is locked. Check LogonUI in this session first.
        if (sessionId > 0 && LockScreenIsUp(sessionId))
        {
            desktopName = LockedDesktop;
            return false;
        }

        var desktop = OpenInputDesktop(0, false, DesktopReadObjects);
        if (desktop == IntPtr.Zero)
        {
            // Locked sessions commonly refuse this outright: there is no input desktop to hand out.
            return false;
        }

        try
        {
            var name = new StringBuilder(256);
            if (!GetUserObjectInformation(desktop, UserObjectName, name, name.Capacity * sizeof(char), out _))
            {
                return false;
            }

            desktopName = name.ToString();
            return !string.Equals(desktopName, LockedDesktop, StringComparison.OrdinalIgnoreCase);
        }
        finally
        {
            CloseDesktop(desktop);
        }
    }
}
