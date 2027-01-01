using System.Runtime.InteropServices;
using System.Text;

namespace Regency.Agent.Core.Channel;

/// <summary>
/// Whether a person could answer a window on this machine right now.
///
/// The approval window is the product's whole safety story, and it only means something if somebody
/// is looking at the screen it opens on. A locked session still has a desktop, but it is Winlogon's,
/// so a prompt drawn there is invisible: it would sit for its twenty-five seconds, expire, and tell
/// the caller nothing. A session with no desktop at all is the same problem with a different cause.
///
/// The probe is the input desktop itself: if it belongs to Winlogon the machine is locked, and if it
/// cannot be opened at all there is nothing to draw on.
/// </summary>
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

    /// <summary>
    /// True while the lock screen owns this session. LogonUI runs in the user's own session for as
    /// long as the machine is locked, and the approval window would be drawn behind it.
    /// </summary>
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
            // A process list that cannot be read must not stop a prompt that might be visible.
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
            // An unreadable session id is not a reason to refuse a prompt that might be visible.
        }

        // Session 0 is where a service runs: no person, no desktop to ask on.
        if (sessionId == 0)
        {
            return false;
        }

        // Measured on Windows 11: OpenInputDesktop keeps returning the session's "Default" desktop
        // while the machine is locked, so the desktop name alone says a prompt would be visible when
        // it would not. What does change is LogonUI, which owns the lock screen inside the session.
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
