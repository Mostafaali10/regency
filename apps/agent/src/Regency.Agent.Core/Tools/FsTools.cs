using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using Microsoft.Win32.SafeHandles;

namespace Regency.Agent.Core.Tools;

public sealed record FileReadResult(
    bool Ok,
    string? ErrorCode,
    string? Path,
    long Bytes,
    string? Sha256,
    string? Text);

/// <summary>
/// File access. The path-root check is enforced here, on the device: the server may
/// narrow the roots, never widen them (decision D6).
/// </summary>
public sealed partial class FsTools
{
    /// <summary>One file read may carry at most 1 MiB; a larger file returns E_RANGE_TOO_LARGE.</summary>
    public const int MaxReadBytes = 1024 * 1024;

    private readonly string[] _roots;

    /// <summary>How many file digests are remembered. A cache, not a store.</summary>
    private const int MaxRememberedDigests = 32;

    /// <summary>
    /// Whole-file digests, keyed by path and remembered until the file's length or write time
    /// changes. Recomputing it on every range meant a hundred ranges of a hundred-megabyte file
    /// read ten gigabytes to answer a hundred small questions.
    /// </summary>
    private readonly System.Collections.Concurrent.ConcurrentDictionary<
        string,
        (long Length, DateTime ModifiedUtc, string Sha256)> _digests = new(StringComparer.OrdinalIgnoreCase);

    private readonly string? _workspace;
    private static readonly SemaphoreSlim DataWrites = new(1, 1);

    internal bool CanCreateData(string path, string content, string? staged = null)
    {
        if (_workspace is null || !Path.IsPathFullyQualified(path) || content.Length > MaxWriteCharacters ||
            content.Any(c => char.IsControl(c) && c is not ('\n' or '\r' or '\t'))) return false;
        try
        {
            if (!IsAllowed(path, out var target) ||
                !string.Equals(Path.GetDirectoryName(target), _workspace, StringComparison.Ordinal) ||
                !Directory.Exists(_workspace) || File.Exists(target) || Directory.Exists(target)) return false;
            var name = Path.GetFileName(target);
            if (!name.EndsWith(".txt", StringComparison.OrdinalIgnoreCase) || name.Length is < 5 or > 128 ||
                !char.IsAsciiLetterOrDigit(name[0]) ||
                name[..^4].Any(c => !char.IsAsciiLetterOrDigit(c) && c is not ('-' or '_' or ' '))) return false;
            var stem = name[..^4].TrimEnd().ToUpperInvariant();
            if (stem is "CON" or "PRN" or "AUX" or "NUL" ||
                (stem.Length == 4 && stem[..3] is "COM" or "LPT" && char.IsAsciiDigit(stem[3]))) return false;
            using var pins = PinDirectory(_workspace);
            if (pins is null) return false;
            var bytes = (long)Encoding.UTF8.GetByteCount(content);
            int count = 0;
            foreach (var item in new DirectoryInfo(_workspace).EnumerateFileSystemInfos())
            {
                if (item.FullName == staged) continue;
                if (++count >= 256 || item is not FileInfo file ||
                    (item.Attributes & FileAttributes.ReparsePoint) != 0) return false;
                bytes += file.Length;
                if (bytes > 10 * 1024 * 1024) return false;
            }
            return true;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or ArgumentException)
        {
            return false;
        }
    }

    public FsTools(IEnumerable<string> roots, string? workspace = null)
    {
        ArgumentNullException.ThrowIfNull(roots);

        _workspace = workspace is null ? null : Path.GetFullPath(workspace);
        _roots = roots.Select(Path.GetFullPath).ToArray();

        if (_roots.Length == 0)
        {
            throw new ArgumentException("at least one path root is required", nameof(roots));
        }
    }

    public IReadOnlyList<string> Roots => _roots;

    /// <summary>
    /// True when the candidate path is inside one of the roots. Comparison is on the resolved
    /// full path, and a trailing separator is required so that C:\work-evil does not match C:\work.
    /// </summary>
    public bool IsWithinRoots(string candidate, out string resolved)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(candidate);

        resolved = Path.GetFullPath(candidate);

        foreach (var root in _roots)
        {
            if (string.Equals(resolved, root, StringComparison.OrdinalIgnoreCase))
            {
                return true;
            }

            var prefix = root.EndsWith(Path.DirectorySeparatorChar)
                ? root
                : root + Path.DirectorySeparatorChar;

            if (resolved.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
            {
                return true;
            }
        }

        return false;
    }

    /// <summary>
    /// Writes one file inside the roots. The caller has already been approved at the machine;
    /// this only enforces the guards the machine keeps regardless of who asked.
    /// </summary>
    public async Task<(bool Ok, string? ErrorCode, string? Path, long BytesWritten)> WriteAsync(
        string path,
        string content,
        string mode,
        bool createDirectories,
        CancellationToken cancellationToken = default,
        bool mayReplace = true)
    {
        if (mayReplace) return await WriteCoreAsync(path, content, mode, createDirectories, cancellationToken, true);
        await DataWrites.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            if (File.Exists(path)) return (false, "E_EXISTS", null, 0);
            using var workspace = _workspace is null ? null : PinDirectory(_workspace);
            if (workspace is null || !CanCreateData(path, content)) return (false, "E_PATH_DENIED", null, 0);
            return await WriteCoreAsync(path, content, WriteMode.Create, false, cancellationToken, false);
        }
        finally { DataWrites.Release(); }
    }

    private async Task<(bool Ok, string? ErrorCode, string? Path, long BytesWritten)> WriteCoreAsync(
        string path, string content, string mode, bool createDirectories, CancellationToken cancellationToken, bool mayReplace)
    {
        mode = WriteMode.Normalize(mode);

        if (content.Length > MaxWriteCharacters)
        {
            return (false, "E_TOO_LARGE", null, 0);
        }

        // The guard runs on the resolved path, before anything is created: a path that leaves the
        // roots must not even have its parent directory made.
        var parent = Path.GetDirectoryName(Path.GetFullPath(path));

        if (parent is null || !IsWithinRoots(parent, out var resolvedParent) || EscapesThroughALink(resolvedParent))
        {
            return (false, "E_PATH_DENIED", null, 0);
        }

        if (!IsAllowed(path, out var resolved))
        {
            return (false, "E_PATH_DENIED", null, 0);
        }

        if (Directory.Exists(resolved))
        {
            return (false, "E_EXISTS", resolved, 0);
        }

        if (mode == WriteMode.Create && File.Exists(resolved))
        {
            return (false, "E_EXISTS", resolved, 0);
        }

        try
        {
            cancellationToken.ThrowIfCancellationRequested();
            using var pins = PinChain(resolvedParent, createDirectories, cancellationToken);
            if (pins is null || !IsAllowed(resolved, out _))
            {
                return (false, "E_PATH_DENIED", null, 0);
            }

            cancellationToken.ThrowIfCancellationRequested();

            var bytes = new System.Text.UTF8Encoding(encoderShouldEmitUTF8Identifier: false).GetBytes(content);

            if (mode == WriteMode.Append)
            {
                return await AppendAsync(resolved, bytes, mayReplace, cancellationToken).ConfigureAwait(false);
            }

            // Write beside the target, then move it into place. Truncating first meant a write
            // cancelled half way left an empty file where the old one had been: the change landed
            // and the bytes never did. A move either happens or it does not.
            var temporary = Path.Combine(
                resolvedParent,
                $".{Path.GetFileName(resolved)}.{Guid.NewGuid():N}.tmp");

            try
            {
                await using (var stream = new FileStream(
                    temporary,
                    FileMode.CreateNew,
                    FileAccess.Write,
                    FileShare.None,
                    bufferSize: 64 * 1024,
                    FileOptions.Asynchronous))
                {
                    // The temporary file sits in the target's own directory, so proving this handle
                    // is inside the roots proves the directory it was created in is too.
                    if (!HandleIsInsideRoots(stream.SafeFileHandle, temporary, out _))
                    {
                        return (false, "E_PATH_DENIED", null, 0);
                    }

                    await stream.WriteAsync(bytes, cancellationToken).ConfigureAwait(false);
                    await stream.FlushAsync(cancellationToken).ConfigureAwait(false);
                }

                cancellationToken.ThrowIfCancellationRequested();

                // Recount after staging. The atomic create-only move still owns the final existence check.
                if (!mayReplace && !CanCreateData(path, content, temporary))
                    return (false, File.Exists(resolved) ? "E_EXISTS" : "E_PATH_DENIED", null, 0);
                cancellationToken.ThrowIfCancellationRequested();
                File.Move(temporary, resolved, overwrite: mode != WriteMode.Create && mayReplace);

                return (true, null, resolved, bytes.Length);
            }
            finally
            {
                // Whatever happened above, the temporary file does not outlive this call.
                TryDelete(temporary);
            }
        }
        catch (OperationCanceledException)
        {
            return (false, "E_CANCELLED", null, 0);
        }
        catch (IOException) when ((mode == WriteMode.Create || !mayReplace) && File.Exists(resolved))
        {
            return (false, "E_EXISTS", resolved, 0);
        }
        catch (DirectoryNotFoundException)
        {
            return (false, "E_PATH_DENIED", resolved, 0);
        }
        catch (IOException)
        {
            return (false, "E_DISK_FULL", resolved, 0);
        }
        catch (UnauthorizedAccessException)
        {
            return (false, "E_PATH_DENIED", resolved, 0);
        }
    }

    // No COPY_ALLOWED or REPLACE_EXISTING. The rename itself must enforce both
    // restrictions even if another writer wins the race to create the target.
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, ExactSpelling = true)]
    private static extern bool MoveFileExW(string source, string destination, uint flags);

    private string? ContainingRoot(string path) => _roots
        .Where(root => path.StartsWith(Path.TrimEndingDirectorySeparator(root) + Path.DirectorySeparatorChar,
            StringComparison.OrdinalIgnoreCase))
        .OrderByDescending(root => root.Length)
        .FirstOrDefault();

    public string? Move(string path, string destination, bool createParents, CancellationToken token)
    {
        if (OnAnotherVolume(path, destination) || !IsAllowed(path, out var source) ||
            !IsAllowed(destination, out var target)) return "E_PATH_DENIED";

        source = Path.TrimEndingDirectorySeparator(source);
        target = Path.TrimEndingDirectorySeparator(target);
        var root = ContainingRoot(source);
        if (root is null || !string.Equals(root, ContainingRoot(target), StringComparison.OrdinalIgnoreCase) ||
            _roots.Any(r => string.Equals(Path.TrimEndingDirectorySeparator(r), source, StringComparison.OrdinalIgnoreCase)) ||
            target.StartsWith(source + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
            return "E_PATH_DENIED";

        using var from = PinDirectory(Path.GetDirectoryName(source)!);
        if (from is null || !IsAllowed(source, out _)) return "E_PATH_DENIED";
        if (!File.Exists(source) && !Directory.Exists(source)) return "E_NOT_FOUND";

        var parent = Path.GetDirectoryName(target)!;
        if (!createParents && !Directory.Exists(parent)) return "E_NOT_FOUND";
        using var to = PinDirectory(parent, createParents, token);
        if (to is null || !IsAllowed(target, out _) || !IsAllowed(source, out _)) return "E_PATH_DENIED";
        if (File.Exists(target) || Directory.Exists(target)) return "E_EXISTS";

        token.ThrowIfCancellationRequested();
        if (MoveFileExW(source, target, 0)) return null;
        return Marshal.GetLastWin32Error() switch
        {
            2 or 3 => "E_NOT_FOUND",
            80 or 183 => "E_EXISTS",
            5 or 17 => "E_PATH_DENIED",
            _ => "E_INTERNAL",
        };
    }

    /// <summary>One write may carry at most this much text.</summary>
    public const int MaxWriteCharacters = 1024 * 1024;

    /// <summary>
    /// Moves a file or folder into the quarantine directory. Nothing is destroyed: a delete that
    /// cannot be undone is a delete nobody can be talked out of.
    /// </summary>
    public (bool Ok, string? ErrorCode, string? Quarantined) Delete(
        string path,
        bool recursive,
        string quarantineDirectory,
        CancellationToken cancellationToken = default)
    {
        if (!IsAllowed(path, out var resolved))
        {
            return (false, "E_PATH_DENIED", null);
        }

        // A root is the boundary itself, not a thing inside it. Quarantining one would take the
        // user's whole folder in a single call, so it is refused here.
        var boundary = Path.TrimEndingDirectorySeparator(resolved);
        if (_roots.Any(root => string.Equals(Path.TrimEndingDirectorySeparator(root), boundary, StringComparison.OrdinalIgnoreCase)))
        {
            return (false, "E_PATH_DENIED", null);
        }

        var parent = Path.GetDirectoryName(Path.TrimEndingDirectorySeparator(resolved));
        using var parentPins = parent is null ? null : PinChain(parent, false);
        if (parentPins is null || !IsAllowed(resolved, out _)) return (false, "E_PATH_DENIED", null);
        var isFile = File.Exists(resolved);
        var isDirectory = Directory.Exists(resolved);

        if (!isFile && !isDirectory)
        {
            return (false, "E_NOT_FOUND", null);
        }

        if (isDirectory && !recursive)
        {
            using var pins = PinDirectory(resolved);
            if (pins is null) return (false, "E_PATH_DENIED", null);
            if (Directory.EnumerateFileSystemEntries(resolved).Any()) return (false, "E_NOT_EMPTY", null);
        }

        if (cancellationToken.IsCancellationRequested) return (false, "E_CANCELLED", null);
        using var quarantinePins = PinChain(quarantineDirectory, true);
        if (quarantinePins is null) return (false, "E_PATH_DENIED", null);

        var target = Path.Combine(
            quarantineDirectory,
            $"{DateTimeOffset.UtcNow:yyyyMMddTHHmmssZ}-{Path.GetFileName(resolved.TrimEnd(Path.DirectorySeparatorChar))}");

        // The move is the change. Everything before it is inspection, so a cancel that arrives
        // here still leaves the machine exactly as it was.
        if (cancellationToken.IsCancellationRequested)
        {
            return (false, "E_CANCELLED", null);
        }

        // A cross-volume File.Move can copy and delete internally. Keep the
        // source intact until the entire quarantine copy is ready.
        if (OnAnotherVolume(resolved, target))
        {
            var copy = target + "-" + Guid.NewGuid().ToString("N");
            var committed = false;
            try
            {
                if (isFile) CopyFile(resolved, copy, cancellationToken);
                else CopyDirectory(resolved, copy, cancellationToken);

                cancellationToken.ThrowIfCancellationRequested();
                // From here the backup must survive even a partially failed removal.
                committed = true;
                if (isFile) File.Delete(resolved);
                else Directory.Delete(resolved, recursive: true);
                return (true, null, copy);
            }
            catch (OperationCanceledException) { return (false, "E_CANCELLED", null); }
            catch (IOException) { return (false, "E_QUARANTINE_FAILED", null); }
            catch (UnauthorizedAccessException) { return (false, "E_PATH_DENIED", null); }
            finally
            {
                if (!committed)
                {
                    if (isFile) TryDelete(copy);
                    else
                    {
                        try { Directory.Delete(copy, recursive: true); }
                        catch (IOException) { }
                        catch (UnauthorizedAccessException) { }
                    }
                }
            }
        }

        try
        {
            if (cancellationToken.IsCancellationRequested) return (false, "E_CANCELLED", null);
            if (isFile) File.Move(resolved, target);
            else Directory.Move(resolved, target);
            return (true, null, target);
        }
        catch (IOException)
        {
            return (false, "E_NOT_EMPTY", null);
        }
        catch (UnauthorizedAccessException)
        {
            return (false, "E_PATH_DENIED", null);
        }
    }

    /// <summary>
    /// Reject reparse components, alternate streams and files with multiple names.
    /// Every tool path goes through this, not only the file read: listing a junction pointed
    /// outside the roots leaks the same names a read would have leaked the contents of.
    /// </summary>
    public bool IsAllowed(string candidate, out string resolved) =>
        IsWithinRoots(candidate, out resolved) && !EscapesThroughALink(resolved);

    /// <summary>
    /// Reads the bytes, bounded, with the same guards as <see cref="ReadAsync"/>. Binary content
    /// has no business being decoded as text first: a PNG is not an unreadable text file.
    ///
    /// A range is read when <paramref name="offset"/> is given: the caller asks for a window into
    /// the file instead of the whole thing, which is the only way a file larger than one call can
    /// carry is readable at all. The digest and the total always describe the whole file, so a
    /// caller that assembles the ranges can prove it holds exactly what is on the disk.
    /// </summary>
    public async Task<(bool Ok, string? ErrorCode, string? Path, byte[]? Bytes, long TotalBytes, string? Sha256)> ReadBytesAsync(
        string path,
        int maxBytes = MaxReadBytes,
        long? offset = null,
        CancellationToken cancellationToken = default)
    {
        maxBytes = Math.Clamp(maxBytes, 1, MaxReadBytes);
        var start = Math.Max(0, offset ?? 0);

        if (!IsAllowed(path, out var resolved))
        {
            return (false, "E_PATH_DENIED", null, null, 0, null);
        }

        if (!File.Exists(resolved))
        {
            return (false, "E_NOT_FOUND", resolved, null, 0, null);
        }

        using var pins = PinDirectory(Path.GetDirectoryName(resolved)!);
        if (pins is null) return (false, "E_PATH_DENIED", null, null, 0, null);
        try
        {
            await using var stream = new FileStream(
                resolved,
                FileMode.Open,
                FileAccess.Read,
                FileShare.Read,
                bufferSize: 64 * 1024,
                FileOptions.Asynchronous | FileOptions.SequentialScan);

            // The root and link checks above ran on the path. Between that and this open, the
            // path could have been pointed somewhere else. The handle is the thing actually being
            // read, so the check has to be repeated on what the handle resolves to.
            if (!HandleIsInsideRoots(stream.SafeFileHandle, resolved, out _))
            {
                return (false, "E_PATH_DENIED", null, null, 0, null);
            }

            var length = stream.Length;

            // No offset means the whole file, and a whole file that does not fit is still refused:
            // that refusal is what tells the caller to ask for ranges instead.
            if (offset is null && length > maxBytes)
            {
                return (false, "E_RANGE_TOO_LARGE", resolved, null, length, null);
            }

            if (start > length)
            {
                return (false, "E_RANGE_TOO_LARGE", resolved, null, length, null);
            }

            var take = (int)Math.Min(maxBytes, length - start);
            var buffer = new byte[take];

            // Read the window, not the file. Reading from zero every time to hash the whole thing is
            // what made a range cost a full pass; the digest is a separate, remembered question.
            stream.Seek(start, SeekOrigin.Begin);

            var filled = 0;
            while (filled < take)
            {
                var read = await stream
                    .ReadAsync(buffer.AsMemory(filled, take - filled), cancellationToken)
                    .ConfigureAwait(false);

                if (read == 0)
                {
                    break;
                }

                filled += read;
            }

            if (filled != take || stream.Length != length)
            {
                // The file changed while it was being read. Returning what was read with the digest
                // of something else would be a lie about the content.
                return (false, "E_FILE_CHANGED", resolved, null, length, null);
            }

            var sha256 = await WholeFileDigestAsync(resolved, length, cancellationToken).ConfigureAwait(false);

            return (true, null, resolved, buffer, length, sha256);
        }
        catch (FileNotFoundException)
        {
            return (false, "E_NOT_FOUND", resolved, null, 0, null);
        }
        catch (IOException)
        {
            return (false, "E_FILE_UNREADABLE", resolved, null, 0, null);
        }
        catch (UnauthorizedAccessException)
        {
            return (false, "E_PATH_DENIED", resolved, null, 0, null);
        }
    }

    /// <summary>
    /// The digest of the whole file, from the cache when the file has not changed since it was last
    /// asked for, and from one streaming pass when it has. Null when the file changed under the
    /// read: a digest of something else is worse than no digest.
    /// </summary>
    private async Task<string?> WholeFileDigestAsync(string resolved, long length, CancellationToken cancellationToken)
    {
        var modified = File.GetLastWriteTimeUtc(resolved);

        if (_digests.TryGetValue(resolved, out var cached)
            && cached.Length == length
            && cached.ModifiedUtc == modified)
        {
            return cached.Sha256;
        }

        try
        {
            await using var stream = new FileStream(
                resolved,
                FileMode.Open,
                FileAccess.Read,
                FileShare.Read,
                bufferSize: 64 * 1024,
                FileOptions.Asynchronous | FileOptions.SequentialScan);

            if (!IsHandleAllowed(stream.SafeFileHandle, resolved, out _)) return null;
            using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
            var block = new byte[64 * 1024];
            long total = 0;

            while (true)
            {
                var read = await stream.ReadAsync(block.AsMemory(), cancellationToken).ConfigureAwait(false);
                if (read == 0)
                {
                    break;
                }

                hash.AppendData(block, 0, read);
                total += read;
            }

            if (total != length)
            {
                return null;
            }

            var digest = Convert.ToHexString(hash.GetHashAndReset()).ToLowerInvariant();

            if (_digests.Count >= MaxRememberedDigests)
            {
                _digests.Clear();
            }

            _digests[resolved] = (length, modified, digest);
            return digest;
        }
        catch (IOException)
        {
            return null;
        }
        catch (UnauthorizedAccessException)
        {
            return null;
        }
    }

    public async Task<FileReadResult> ReadAsync(
        string path,
        int maxBytes = MaxReadBytes,
        CancellationToken cancellationToken = default)
    {
        // A caller cannot raise the ceiling by asking for more. The constant is the contract, and
        // an unbounded maxBytes turned one read into an out-of-memory on a large file.
        maxBytes = Math.Clamp(maxBytes, 1, MaxReadBytes);

        // IsAllowed, not IsWithinRoots: a read follows a link, so the containment check has to
        // reject a path that leaves the roots through one.
        if (!IsAllowed(path, out var resolved))
        {
            return new FileReadResult(false, "E_PATH_DENIED", null, 0, null, null);
        }

        if (!File.Exists(resolved))
        {
            return new FileReadResult(false, "E_NOT_FOUND", resolved, 0, null, null);
        }

        using var pins = PinDirectory(Path.GetDirectoryName(resolved)!);
        if (pins is null || EscapesThroughALink(resolved))
        {
            return new FileReadResult(false, "E_PATH_DENIED", resolved, 0, null, null);
        }

        // Read through one open handle, bounded, instead of stat-then-read: the file can grow or
        // be swapped between the two, and a length check on the earlier stat proved nothing about
        // the bytes that were actually read.
        byte[] bytes;
        long length;

        try
        {
            await using var stream = new FileStream(
                resolved,
                FileMode.Open,
                FileAccess.Read,
                FileShare.Read,
                bufferSize: 64 * 1024,
                FileOptions.Asynchronous | FileOptions.SequentialScan);

            // Same reason as ReadBytesAsync: prove what the open handle points at, not only what
            // the path resolved to a moment earlier.
            if (!HandleIsInsideRoots(stream.SafeFileHandle, resolved, out var finalReadPath))
            {
                return new FileReadResult(false, "E_PATH_DENIED", null, 0, null, null);
            }

            resolved = finalReadPath;

            length = stream.Length;

            if (length > maxBytes)
            {
                return new FileReadResult(false, "E_RANGE_TOO_LARGE", resolved, length, null, null);
            }

            var buffer = new byte[length];
            var total = 0;

            while (total < buffer.Length)
            {
                var read = await stream.ReadAsync(buffer.AsMemory(total), cancellationToken).ConfigureAwait(false);

                if (read == 0)
                {
                    break;
                }

                total += read;
            }

            if (total < buffer.Length)
            {
                // The file shrank while it was being read. Returning the shorter content with the
                // hash of the whole thing would be a lie about what was read.
                return new FileReadResult(false, "E_FILE_CHANGED", resolved, total, null, null);
            }

            bytes = buffer;
        }
        catch (FileNotFoundException)
        {
            return new FileReadResult(false, "E_NOT_FOUND", resolved, 0, null, null);
        }
        catch (IOException)
        {
            return new FileReadResult(false, "E_FILE_UNREADABLE", resolved, 0, null, null);
        }
        catch (UnauthorizedAccessException)
        {
            return new FileReadResult(false, "E_PATH_DENIED", resolved, 0, null, null);
        }

        string text;

        try
        {
            text = new UTF8Encoding(encoderShouldEmitUTF8Identifier: false, throwOnInvalidBytes: true).GetString(bytes);
        }
        catch (DecoderFallbackException)
        {
            return new FileReadResult(false, "E_NOT_TEXT", resolved, bytes.Length, null, null);
        }

        var sha256 = Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();

        return new FileReadResult(true, null, resolved, bytes.Length, sha256, text);
    }

    /// <summary>
    /// Appends to a file that is already allowed, without writing into the original.
    ///
    /// The old bytes are copied into a temporary file beside the target, the new bytes are appended
    /// there, and the temporary file is moved into place. Appending in place would leave the extra
    /// bytes behind if the call was cancelled half way: the change would have landed and the call
    /// would still report that it did not happen.
    /// </summary>
    private async Task<(bool Ok, string? ErrorCode, string? Path, long BytesWritten)> AppendAsync(
        string resolved,
        byte[] bytes,
        bool mayReplace,
        CancellationToken cancellationToken)
    {
        var directory = Path.GetDirectoryName(resolved)
            ?? throw new InvalidOperationException("a resolved path always has a directory");

        var temporary = Path.Combine(directory, $".{Path.GetFileName(resolved)}.{Guid.NewGuid():N}.tmp");

        try
        {
            if (File.Exists(resolved))
            {
                CopyFile(resolved, temporary, cancellationToken);
            }

            await using (var stream = new FileStream(
                temporary,
                FileMode.OpenOrCreate,
                FileAccess.Write,
                FileShare.None,
                bufferSize: 64 * 1024,
                FileOptions.Asynchronous))
            {
                if (!HandleIsInsideRoots(stream.SafeFileHandle, temporary, out _))
                {
                    return (false, "E_PATH_DENIED", null, 0);
                }

                stream.Seek(0, SeekOrigin.End);
                await stream.WriteAsync(bytes, cancellationToken).ConfigureAwait(false);
                await stream.FlushAsync(cancellationToken).ConfigureAwait(false);
            }

            cancellationToken.ThrowIfCancellationRequested();

            File.Move(temporary, resolved, overwrite: mayReplace);

            return (true, null, resolved, bytes.Length);
        }
        finally
        {
            TryDelete(temporary);
        }
    }

    /// <summary>True when a move between these two paths would have to cross a volume.</summary>
    private static bool OnAnotherVolume(string from, string to)
    {
        var fromRoot = Path.GetPathRoot(Path.GetFullPath(from));
        var toRoot = Path.GetPathRoot(Path.GetFullPath(to));

        return !string.IsNullOrEmpty(fromRoot)
            && !string.IsNullOrEmpty(toRoot)
            && !string.Equals(fromRoot, toRoot, StringComparison.OrdinalIgnoreCase);
    }

    /// <summary>A tree copy, for a quarantine move that cannot be a move.</summary>
    private void CopyDirectory(string source, string destination, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        using var sourcePins = PinDirectory(source);
        if (sourcePins is null) throw new UnauthorizedAccessException();
        using var destinationPins = PinChain(destination, true, token);
        if (destinationPins is null) throw new UnauthorizedAccessException();

        foreach (var file in Directory.EnumerateFiles(source))
        {
            CopyFile(file, Path.Combine(destination, Path.GetFileName(file)), token);
        }

        foreach (var directory in Directory.EnumerateDirectories(source))
        {
            CopyDirectory(directory, Path.Combine(destination, Path.GetFileName(directory)), token);
        }
    }

    private void CopyFile(string source, string destination, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        using var input = File.OpenRead(source);
        if (!IsHandleAllowed(input.SafeFileHandle, source, out _)) throw new UnauthorizedAccessException();
        using var output = new FileStream(destination, FileMode.CreateNew, FileAccess.Write, FileShare.None);
        var buffer = new byte[64 * 1024];
        int count;
        while ((count = input.Read(buffer)) > 0)
        {
            token.ThrowIfCancellationRequested();
            output.Write(buffer, 0, count);
        }
        token.ThrowIfCancellationRequested();
    }

    private static void TryDelete(string path)
    {
        try
        {
            File.Delete(path);
        }
        catch (IOException)
        {
        }
        catch (UnauthorizedAccessException)
        {
        }
    }

    /// <summary>
    /// The same handle check, for callers that open their own stream (the content search does).
    /// A file that resolves inside a root through a symlink has its bytes outside it, and only the
    /// handle can settle which one is true.
    /// </summary>
    public bool IsHandleAllowed(SafeFileHandle handle, string path, out string finalPath) =>
        HandleIsInsideRoots(handle, path, out finalPath);

    /// <summary>
    /// Proves that an open handle is inside the roots, by asking Windows what the handle actually
    /// resolved to. The path can be re-pointed between the check and the open (TOCTOU); the
    /// handle cannot be re-pointed after it exists, so this is the check that holds.
    ///
    /// The final path comes back fully resolved, with every link and junction already followed,
    /// so containment is the only question left to ask of it. A handle whose path cannot be read
    /// is denied: an unprovable guard is not a passed guard.
    /// </summary>
    private bool HandleIsInsideRoots(SafeFileHandle handle, string fallbackPath, out string finalPath)
    {
        return HandleMatches(handle, fallbackPath, out finalPath) && IsWithinRoots(finalPath, out _);
    }

    private static bool HandleMatches(SafeFileHandle handle, string fallbackPath, out string finalPath)
    {
        finalPath = fallbackPath;

        if (!OperatingSystem.IsWindows())
        {
            return false;
        }

        if (!SafeEntry(handle)) return false;
        var buffer = new StringBuilder(1024);
        var length = GetFinalPathNameByHandleW(handle, buffer, (uint)buffer.Capacity, FinalPathFlags);

        if (length == 0)
        {
            return false;
        }

        if (length >= buffer.Capacity)
        {
            buffer = new StringBuilder((int)length + 1);
            length = GetFinalPathNameByHandleW(handle, buffer, (uint)buffer.Capacity, FinalPathFlags);

            if (length == 0 || length >= buffer.Capacity)
            {
                return false;
            }
        }

        var path = buffer.ToString();

        if (path.StartsWith(@"\\?\UNC\", StringComparison.OrdinalIgnoreCase))
        {
            path = @"\\" + path[8..];
        }
        else if (path.StartsWith(@"\\?\", StringComparison.Ordinal))
        {
            path = path[4..];
        }

        finalPath = path;

        return string.Equals(Path.TrimEndingDirectorySeparator(path), Path.TrimEndingDirectorySeparator(fallbackPath),
                StringComparison.OrdinalIgnoreCase);
    }

    private const uint FinalPathFlags = 0x00000000; // FILE_NAME_NORMALIZED | VOLUME_NAME_DOS

    private const uint FileFlagBackupSemantics = 0x02000000; // open a directory, not a file
    private const uint OpenExisting = 3;
    private const uint ListDirectory = 1;
    private const uint ShareReadWrite = 0x00000001 | 0x00000002;

    private sealed class DirectoryPins : IDisposable
    {
        internal readonly Stack<SafeFileHandle> Handles = new();

        public void Dispose()
        {
            while (Handles.TryPop(out var handle)) handle.Dispose();
        }
    }

    internal IDisposable? PinDirectory(string path, bool create = false, CancellationToken token = default) =>
        IsWithinRoots(path, out var resolved) ? PinChain(resolved, create, token) : null;

    // Open each component without following a junction. Keep every ancestor open
    // without delete sharing until enumeration, staging or commit ends.
    // The private variant also protects the agent-owned quarantine outside roots.
    private IDisposable? PinChain(string path, bool create, CancellationToken token = default)
    {
        var pins = new DirectoryPins();
        var success = false;
        try
        {
            var components = new Stack<string>();
            for (string? current = Path.TrimEndingDirectorySeparator(Path.GetFullPath(path));
                current != null; current = Path.GetDirectoryName(current))
            {
                if (Path.GetDirectoryName(current) != null) components.Push(current);
            }
            foreach (var component in components)
            {
                token.ThrowIfCancellationRequested();
                if (create && !Directory.Exists(component)) Directory.CreateDirectory(component);
                var handle = CreateFileW(component, ListDirectory, ShareReadWrite, IntPtr.Zero, OpenExisting,
                    FileFlagBackupSemantics | OpenReparsePoint, IntPtr.Zero);
                pins.Handles.Push(handle);
                if (handle.IsInvalid || !GetFileInformationByHandle(handle, out var info) ||
                    (info.Attributes & FileAttributes.Directory) == 0 ||
                    !HandleMatches(handle, component, out _)) return null;
            }
            success = true;
            return pins;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { return null; }
        finally { if (!success) pins.Dispose(); }
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern SafeFileHandle CreateFileW(
        string lpFileName,
        uint dwDesiredAccess,
        uint dwShareMode,
        IntPtr lpSecurityAttributes,
        uint dwCreationDisposition,
        uint dwFlagsAndAttributes,
        IntPtr hTemplateFile);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern uint GetFinalPathNameByHandleW(
        SafeFileHandle hFile,
        StringBuilder lpszFilePath,
        uint cchFilePath,
        uint dwFlags);

    // BY_HANDLE_FILE_INFORMATION uses 13 consecutive 32-bit words.
    [StructLayout(LayoutKind.Sequential)]
    private struct FileInformation
    {
        public FileAttributes Attributes;
        public uint CreatedLow, CreatedHigh, AccessLow, AccessHigh, WrittenLow, WrittenHigh;
        public uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetFileInformationByHandle(SafeFileHandle handle, out FileInformation info);

    private static bool SafeEntry(SafeFileHandle handle) =>
        GetFileInformationByHandle(handle, out var info) &&
        (info.Attributes & FileAttributes.ReparsePoint) == 0 &&
        ((info.Attributes & FileAttributes.Directory) != 0 || info.Links == 1);

    private const uint OpenReparsePoint = 0x00200000;

    private static bool EscapesThroughALink(string resolved)
    {
        if (resolved.AsSpan(Path.GetPathRoot(resolved)!.Length).Contains(':')) return true;
        for (string? current = resolved; current != null; current = Path.GetDirectoryName(current))
        {
            using var handle = CreateFileW(current, 0, ShareReadWrite | 4, IntPtr.Zero,
                OpenExisting, FileFlagBackupSemantics | OpenReparsePoint, IntPtr.Zero);
            if (handle.IsInvalid)
            {
                if (Marshal.GetLastWin32Error() is 2 or 3) continue;
                return true;
            }
            if (!SafeEntry(handle)) return true;
        }
        return false;
    }
}
