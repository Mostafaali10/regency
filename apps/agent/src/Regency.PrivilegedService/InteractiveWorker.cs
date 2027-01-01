using Microsoft.Win32.SafeHandles;
using System.ComponentModel;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.Principal;

namespace Regency.PrivilegedService;

internal static class InteractiveWorker
{
    internal static int Start(NamedPipeServerStream pipe, string target)
    {
        // Only the authenticated peer's own active session, including an active RDP session.
        const int connectState = 8, active = 0;
        if (!GetNamedPipeClientSessionId(pipe.SafePipeHandle, out var session) || session is 0 or uint.MaxValue ||
            !WTSQuerySessionInformationW(0, session, connectState, out var state, out var size))
            throw new UnauthorizedAccessException();
        try
        {
            if (size != sizeof(int) || Marshal.ReadInt32(state) != active)
                throw new UnauthorizedAccessException();
        }
        finally { WTSFreeMemory(state); }

        using var service = WindowsIdentity.GetCurrent(TokenAccessLevels.Query | TokenAccessLevels.Duplicate);
        if (!service.IsSystem) throw new UnauthorizedAccessException();
        const int impersonation = 2, primary = 1, tokenSessionId = 12;
        const TokenAccessLevels rights = TokenAccessLevels.AssignPrimary | TokenAccessLevels.Duplicate |
            TokenAccessLevels.Query | TokenAccessLevels.AdjustSessionId;
        if (!DuplicateTokenEx(service.AccessToken, rights, 0, impersonation, primary, out var worker))
            throw new Win32Exception();
        using (worker)
        {
            var startup = new StartupInfo { Size = Marshal.SizeOf<StartupInfo>(), Desktop = @"winsta0\default" };
            if (!SetTokenInformation(worker, tokenSessionId, ref session, sizeof(uint)) ||
                !CreateProcessAsUserW(worker, target, 0, 0, 0, false, 0, 0, Environment.SystemDirectory,
                    ref startup, out var process))
                throw new Win32Exception();
            CloseHandle(process.Thread);
            CloseHandle(process.Process);
            return process.Id;
        }
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct StartupInfo
    {
        public int Size;
        public nint Reserved;
        public string Desktop;
        public nint Title;
        public int X, Y, Width, Height, Columns, Rows, Fill, Flags;
        public short Show, ReservedSize;
        public nint ReservedBytes, Input, Output, Error;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ProcessInfo
    {
        public nint Process, Thread;
        public int Id, ThreadId;
    }

    [DllImport("kernel32.dll")]
    private static extern bool GetNamedPipeClientSessionId(SafePipeHandle pipe, out uint session);
    [DllImport("wtsapi32.dll")]
    private static extern bool WTSQuerySessionInformationW(nint server, uint session, int info, out nint data, out int size);
    [DllImport("wtsapi32.dll")]
    private static extern void WTSFreeMemory(nint data);
    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool DuplicateTokenEx(SafeAccessTokenHandle source, TokenAccessLevels rights,
        nint attributes, int level, int type, out SafeAccessTokenHandle token);
    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool SetTokenInformation(SafeAccessTokenHandle token, int info, ref uint value, int size);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    private static extern bool CreateProcessAsUserW(SafeAccessTokenHandle token, string application, nint command,
        nint processAttributes, nint threadAttributes, bool inherit, int flags, nint environment,
        string directory, ref StartupInfo startup, out ProcessInfo process);
    [DllImport("kernel32.dll")]
    private static extern bool CloseHandle(nint handle);
}
