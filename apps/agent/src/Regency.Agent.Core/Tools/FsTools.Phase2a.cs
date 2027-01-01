using System.Text;

namespace Regency.Agent.Core.Tools;

/// <summary>
/// Phase 2a of the 89-tool plan: the primitives the nine filesystem tools need that the first
/// eight did not. Everything here resolves through <see cref="IsAllowed"/> and the pin chain, so
/// the roots stay the device's authority and nothing above this class can widen them (D6).
/// </summary>
public sealed partial class FsTools
{
    /// <summary>
    /// Native metadata for one path. A path that does not exist is not an error: the caller asked
    /// what is there, and "nothing" is an answer it can act on.
    /// </summary>
    public (bool Ok, string? ErrorCode, string? Path, bool Exists, bool IsDirectory, long Bytes,
        DateTime? CreatedUtc, DateTime? ModifiedUtc) Stat(string path)
    {
        if (!IsAllowed(path, out var resolved))
        {
            return (false, "E_PATH_DENIED", null, false, false, 0, null, null);
        }

        try
        {
            if (Directory.Exists(resolved))
            {
                var directory = new DirectoryInfo(resolved);
                return (true, null, resolved, true, true, 0, directory.CreationTimeUtc, directory.LastWriteTimeUtc);
            }

            if (File.Exists(resolved))
            {
                var file = new FileInfo(resolved);
                return (true, null, resolved, true, false, file.Length, file.CreationTimeUtc, file.LastWriteTimeUtc);
            }

            return (true, null, resolved, false, false, 0, null, null);
        }
        catch (UnauthorizedAccessException)
        {
            return (false, "E_PATH_DENIED", null, false, false, 0, null, null);
        }
        catch (IOException)
        {
            return (false, "E_FILE_UNREADABLE", null, false, false, 0, null, null);
        }
    }

    /// <summary>
    /// Creates one directory. An existing directory is the state the caller asked for, so it is
    /// success; a missing parent without <paramref name="recursive"/> is not.
    /// </summary>
    public string? Mkdir(string path, bool recursive)
    {
        if (!IsAllowed(path, out var resolved))
        {
            return "E_PATH_DENIED";
        }

        if (Directory.Exists(resolved))
        {
            return null;
        }

        if (File.Exists(resolved))
        {
            return "E_EXISTS";
        }

        var parent = Path.GetDirectoryName(resolved);
        if (parent is null || !IsWithinRoots(parent, out var resolvedParent) || EscapesThroughALink(resolvedParent))
        {
            return "E_PATH_DENIED";
        }

        if (!recursive && !Directory.Exists(parent))
        {
            return "E_NOT_FOUND";
        }

        try
        {
            using var pins = PinChain(resolvedParent, create: recursive, CancellationToken.None);
            if (pins is null || !IsAllowed(resolved, out _))
            {
                return "E_PATH_DENIED";
            }

            Directory.CreateDirectory(resolved);
            return null;
        }
        catch (UnauthorizedAccessException)
        {
            return "E_PATH_DENIED";
        }
        catch (IOException)
        {
            return "E_INTERNAL";
        }
    }

    /// <summary>
    /// Copies one file, or one tree when <paramref name="recursive"/>. Every path on both sides is
    /// checked against the roots as it is walked: a copy is two paths a caller chose, and neither
    /// one is trusted because the other was.
    /// </summary>
    public string? Copy(string path, string destination, bool recursive, bool force, bool createParents,
        CancellationToken cancellationToken)
    {
        if (!IsAllowed(path, out var source) || !IsAllowed(destination, out var target))
        {
            return "E_PATH_DENIED";
        }

        var isDirectory = Directory.Exists(source);
        if (!isDirectory && !File.Exists(source))
        {
            return "E_NOT_FOUND";
        }

        if (isDirectory && !recursive)
        {
            return "E_BAD_ARGS";
        }

        // A directory copied into itself walks forever: every file it writes appears in the source
        // it is still enumerating. Refused before anything is created.
        if (isDirectory)
        {
            var boundary = Path.TrimEndingDirectorySeparator(source) + Path.DirectorySeparatorChar;
            if ((Path.TrimEndingDirectorySeparator(target) + Path.DirectorySeparatorChar)
                .StartsWith(boundary, StringComparison.OrdinalIgnoreCase))
            {
                return "E_PATH_DENIED";
            }
        }

        var parent = Path.GetDirectoryName(target);
        if (parent is null || !IsWithinRoots(parent, out var resolvedParent) || EscapesThroughALink(resolvedParent))
        {
            return "E_PATH_DENIED";
        }

        try
        {
            if (!Directory.Exists(parent))
            {
                if (!createParents)
                {
                    return "E_NOT_FOUND";
                }

                Directory.CreateDirectory(parent);
            }

            if (File.Exists(target) || Directory.Exists(target))
            {
                if (!force)
                {
                    return "E_EXISTS";
                }
            }

            if (isDirectory)
            {
                CopyTree(source, target, force, cancellationToken);
            }
            else
            {
                File.Copy(source, target, overwrite: force);
            }

            return null;
        }
        catch (OperationCanceledException)
        {
            return "E_CANCELLED";
        }
        catch (UnauthorizedAccessException)
        {
            return "E_PATH_DENIED";
        }
        catch (IOException)
        {
            return "E_INTERNAL";
        }
    }

    private void CopyTree(string source, string destination, bool force, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();

        if (!IsAllowed(destination, out var resolvedDestination))
        {
            throw new UnauthorizedAccessException();
        }

        Directory.CreateDirectory(resolvedDestination);

        foreach (var file in Directory.EnumerateFiles(source))
        {
            cancellationToken.ThrowIfCancellationRequested();

            if (!IsAllowed(file, out var resolvedSource) || !IsAllowed(
                    Path.Combine(resolvedDestination, Path.GetFileName(file)), out var resolvedTarget))
            {
                throw new UnauthorizedAccessException();
            }

            File.Copy(resolvedSource, resolvedTarget, overwrite: force);
        }

        foreach (var directory in Directory.EnumerateDirectories(source))
        {
            cancellationToken.ThrowIfCancellationRequested();

            if (!IsAllowed(directory, out var resolvedChild))
            {
                throw new UnauthorizedAccessException();
            }

            CopyTree(resolvedChild, Path.Combine(resolvedDestination, Path.GetFileName(resolvedChild)), force, cancellationToken);
        }
    }

    /// <summary>
    /// The byte-level twin of <see cref="WriteAsync"/>: same guards, same staging beside the target
    /// and the same move into place, so a cancelled write never leaves an empty file behind.
    /// </summary>
    public async Task<(bool Ok, string? ErrorCode, string? Path, long BytesWritten)> WriteBytesAsync(
        string path,
        byte[] bytes,
        string mode,
        bool createDirectories,
        CancellationToken cancellationToken = default)
    {
        mode = WriteMode.Normalize(mode);

        if (bytes.LongLength > MaxReadBytes)
        {
            return (false, "E_RANGE_TOO_LARGE", null, 0);
        }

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

            if (mode == WriteMode.Append)
            {
                return await AppendAsync(resolved, bytes, mayReplace: true, cancellationToken).ConfigureAwait(false);
            }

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
                    if (!HandleIsInsideRoots(stream.SafeFileHandle, temporary, out _))
                    {
                        return (false, "E_PATH_DENIED", null, 0);
                    }

                    await stream.WriteAsync(bytes, cancellationToken).ConfigureAwait(false);
                    await stream.FlushAsync(cancellationToken).ConfigureAwait(false);
                }

                cancellationToken.ThrowIfCancellationRequested();
                File.Move(temporary, resolved, overwrite: mode != WriteMode.Create);

                return (true, null, resolved, bytes.LongLength);
            }
            finally
            {
                TryDelete(temporary);
            }
        }
        catch (OperationCanceledException)
        {
            return (false, "E_CANCELLED", null, 0);
        }
        catch (DirectoryNotFoundException)
        {
            return (false, "E_NOT_FOUND", null, 0);
        }
        catch (UnauthorizedAccessException)
        {
            return (false, "E_PATH_DENIED", null, 0);
        }
        catch (IOException)
        {
            return (false, "E_INTERNAL", null, 0);
        }
    }
}
