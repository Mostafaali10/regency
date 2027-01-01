using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;

namespace Regency.PrivilegedService;

/// <summary>
/// The broker's pipe grants write access to the whole logon session, so the session alone says
/// nothing about which program is calling. The peer must be the agent image recorded at enrollment.
/// Every failure here is a refusal: no id, no image, no record, or a different path.
/// </summary>
internal static class PeerImage
{
    private const int QueryLimitedInformation = 0x1000;

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetNamedPipeClientProcessId(Microsoft.Win32.SafeHandles.SafePipeHandle pipe, out uint clientProcessId);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr OpenProcess(int access, [MarshalAs(UnmanagedType.Bool)] bool inherit, uint processId);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CloseHandle(IntPtr handle);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool QueryFullProcessImageName(IntPtr process, int flags, StringBuilder name, ref int size);

    /// <summary>The process on the client end of the pipe, or 0 when Windows will not say.</summary>
    internal static int ClientProcessId(NamedPipeServerStream pipe)
    {
        try
        {
            return GetNamedPipeClientProcessId(pipe.SafePipeHandle, out var id) ? (int)id : 0;
        }
        catch (Exception error) when (error is IOException or ObjectDisposedException or ArgumentException)
        {
            return 0;
        }
    }

    /// <summary>The image path of a live process, or null when it cannot be read.</summary>
    internal static string? Resolve(int processId)
    {
        if (processId <= 0) return null;
        var handle = OpenProcess(QueryLimitedInformation, false, (uint)processId);
        if (handle == IntPtr.Zero) return null;
        try
        {
            var size = 1024;
            var buffer = new StringBuilder(size);
            return QueryFullProcessImageName(handle, 0, buffer, ref size) ? buffer.ToString() : null;
        }
        finally { CloseHandle(handle); }
    }

    /// <summary>Windows paths are case-insensitive, so the comparison is.</summary>
    internal static bool Allowed(string? image, string? recorded)
    {
        if (string.IsNullOrWhiteSpace(image) || string.IsNullOrWhiteSpace(recorded)) return false;
        try
        {
            return string.Equals(Path.GetFullPath(image), Path.GetFullPath(recorded), StringComparison.OrdinalIgnoreCase);
        }
        catch (Exception error) when (error is ArgumentException or NotSupportedException or PathTooLongException)
        {
            return false;
        }
    }

    /// <summary>The certificate hash of a signed image, or null when it is unsigned or unreadable.</summary>
    internal static string? Signer(string? path)
    {
        if (string.IsNullOrWhiteSpace(path)) return null;
        try
        {
#pragma warning disable SYSLIB0057
            using var certificate = System.Security.Cryptography.X509Certificates.X509Certificate.CreateFromSignedFile(path);
#pragma warning restore SYSLIB0057
            return certificate.GetCertHashString();
        }
        catch (Exception error) when (error is CryptographicException or IOException or ArgumentException or UnauthorizedAccessException)
        {
            return null;
        }
    }

    /// <summary>
    /// When the recorded image is signed, the caller must be signed by the same publisher, so
    /// replacing the file at the recorded path is not enough. An unsigned development build falls
    /// back to the path check alone, which is the weaker case and is documented as such.
    /// </summary>
    internal static bool SamePublisher(string? image, string? recorded)
    {
        var expected = Signer(recorded);
        if (expected is null) return true;
        var actual = Signer(image);
        return actual is not null && string.Equals(actual, expected, StringComparison.OrdinalIgnoreCase);
    }
}
