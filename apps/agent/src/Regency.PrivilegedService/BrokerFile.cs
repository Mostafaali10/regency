using Microsoft.Win32.SafeHandles;
using Regency.Protocol;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;

namespace Regency.PrivilegedService;

internal static class BrokerFile
{
    internal static bool ValidPath(string path) =>
        path.Length is > 3 and < 32760 && char.IsAsciiLetter(path[0]) && path[1..3] == @":\" &&
        path[3..].Split('\\').All(part => part.Length > 0 && !part.EndsWith('.') && !part.EndsWith(' ') &&
            part.IndexOfAny(Path.GetInvalidFileNameChars()) < 0);

    internal static object Execute(string path, string? text)
    {
        using var handle = Open(path, text != null);
        if (!GetFileInformationByHandle(handle, out var info) || info.Links != 1 ||
            (info.Attributes & FileAttributes.ReparsePoint) != 0)
            throw new UnauthorizedAccessException();
        if (text != null)
        {
            var bytes = Encoding.UTF8.GetBytes(text);
            RandomAccess.Write(handle, bytes, 0);
            RandomAccess.SetLength(handle, bytes.Length);
            RandomAccess.FlushToDisk(handle);
            return new { bytes = bytes.Length };
        }
        using var stream = new FileStream(handle, FileAccess.Read);
        if (stream.Length > BrokerProtocol.Limit) throw new InvalidDataException();
        var data = new byte[stream.Length];
        stream.ReadExactly(data);
        var result = new { text = new UTF8Encoding(false, true).GetString(data) };
        if (JsonSerializer.SerializeToUtf8Bytes(BrokerReply.Ok(result)).Length > BrokerProtocol.Limit)
            throw new InvalidDataException();
        return result;
    }

    // OBJ_DONT_REPARSE checks every component during the open. Never truncate before checking link count.
    private static SafeFileHandle Open(string path, bool write)
    {
        var name = @"\??\" + path;
        var buffer = Marshal.StringToHGlobalUni(name);
        var pointer = Marshal.AllocHGlobal(Marshal.SizeOf<UnicodeString>());
        try
        {
            var length = (ushort)(name.Length * 2);
            Marshal.StructureToPtr(new UnicodeString { Length = length, MaximumLength = length, Buffer = buffer }, pointer, false);
            var attributes = new ObjectAttributes { Size = Marshal.SizeOf<ObjectAttributes>(), Name = pointer, Flags = 0x1000 };
            const uint synchronize = 0x100000, readAttributes = 0x80, nonDirectorySynchronous = 0x60;
            const uint open = 1, openIf = 3;
            var status = NtCreateFile(out var handle, synchronize | readAttributes | (write ? 2u : 1u),
                ref attributes, out _, 0, 0, 0, write ? openIf : open, nonDirectorySynchronous, 0, 0);
            if (status == 0) return handle;
            handle.Dispose();
            throw status switch
            {
                0xC0000034 or 0xC000003A => new FileNotFoundException(),
                0xC0000043 => new IOException(),
                _ => new UnauthorizedAccessException()
            };
        }
        finally
        {
            Marshal.FreeHGlobal(pointer);
            Marshal.FreeHGlobal(buffer);
        }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct UnicodeString { public ushort Length, MaximumLength; public nint Buffer; }
    [StructLayout(LayoutKind.Sequential)]
    private struct ObjectAttributes
    {
        public int Size;
        public nint Root, Name;
        public uint Flags;
        public nint Security, Quality;
    }
    [StructLayout(LayoutKind.Explicit, Size = 52)]
    private struct FileInfo
    {
        [FieldOffset(0)] public FileAttributes Attributes;
        [FieldOffset(40)] public uint Links;
    }
    [DllImport("kernel32.dll")]
    private static extern bool GetFileInformationByHandle(SafeFileHandle handle, out FileInfo info);
    [StructLayout(LayoutKind.Sequential)]
    private struct IoStatus { public nint Status, Information; }
    [DllImport("ntdll.dll")]
    private static extern uint NtCreateFile(out SafeFileHandle handle, uint access, ref ObjectAttributes attributes,
        out IoStatus status, nint allocation, uint flags,
        uint share, uint disposition, uint options, nint extended, uint size);
}
