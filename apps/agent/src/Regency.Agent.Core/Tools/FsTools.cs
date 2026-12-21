using System.Security.Cryptography;
using System.Text;

namespace Regency.Agent.Core.Tools;

public sealed record FileReadResult(
    bool Ok,
    string? ErrorCode,
    string? Path,
    long Bytes,
    string? Sha256,
    string? Text);

/// <summary>
/// Read-only file access. The path-root check is enforced here, on the device: the server may
/// narrow the roots, never widen them (decision D6).
/// </summary>
public sealed class FsTools
{
    /// <summary>One file read may carry at most 1 MiB; a larger file returns E_RANGE_TOO_LARGE.</summary>
    public const int MaxReadBytes = 1024 * 1024;

    private readonly string[] _roots;

    public FsTools(IEnumerable<string> roots)
    {
        ArgumentNullException.ThrowIfNull(roots);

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

    public async Task<FileReadResult> ReadAsync(
        string path,
        int maxBytes = MaxReadBytes,
        CancellationToken cancellationToken = default)
    {
        if (!IsWithinRoots(path, out var resolved))
        {
            return new FileReadResult(false, "E_PATH_DENIED", null, 0, null, null);
        }

        if (!File.Exists(resolved))
        {
            return new FileReadResult(false, "E_NOT_FOUND", resolved, 0, null, null);
        }

        // A link or junction can point outside the roots even when its own path is inside.
        var linkTarget = File.ResolveLinkTarget(resolved, returnFinalTarget: true);

        if (linkTarget is not null && !IsWithinRoots(linkTarget.FullName, out _))
        {
            return new FileReadResult(false, "E_PATH_DENIED", resolved, 0, null, null);
        }

        var info = new FileInfo(resolved);

        if (info.Length > maxBytes)
        {
            return new FileReadResult(false, "E_RANGE_TOO_LARGE", resolved, info.Length, null, null);
        }

        var bytes = await File.ReadAllBytesAsync(resolved, cancellationToken).ConfigureAwait(false);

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
}
