namespace Regency.Agent.Core.Tools;

/// <summary>One match, as the protocol reports it: where it is, and what matched there.</summary>
public sealed record SearchHit(string Path, string Name, long Bytes, int? Line, string? Excerpt);

public sealed record SearchResult(
    bool Ok,
    string? ErrorCode,
    IReadOnlyList<SearchHit> Hits,
    bool Truncated,
    long ElapsedMs);

/// <summary>
/// Searching under a root. Read-only, so it needs no approval, which is exactly why it is capped
/// here rather than trusted: a search that walks a whole drive, or reads a 4 GB file line by line,
/// is a way to hang the agent and call it a feature.
///
/// Nothing here follows a link out of the roots. A directory link is skipped, because the root
/// check that guards every other tool cannot be applied to a path it never sees coming.
/// </summary>
public sealed class SearchTools
{
    private readonly FsTools _fs;

    public SearchTools(FsTools fs)
    {
        ArgumentNullException.ThrowIfNull(fs);
        _fs = fs;
    }

    /// <summary>How long one search may run before it gives up and says so.</summary>
    public static readonly TimeSpan Budget = TimeSpan.FromSeconds(10);

    /// <summary>Directories that are never worth walking: they are machine output, not the person's files.</summary>
    private static readonly HashSet<string> Skipped = new(StringComparer.OrdinalIgnoreCase)
    {
        ".git", "node_modules", "bin", "obj", ".vs", "packages", "$RECYCLE.BIN", "System Volume Information",
    };

    /// <summary>Files larger than this are not read for content; they are still matched by name.</summary>
    private const long MaxContentBytes = 2L * 1024 * 1024;

    /// <summary>How much of a matching line is returned. A whole minified line is not an excerpt.</summary>
    private const int MaxExcerpt = 200;

    public SearchResult Search(
        string root,
        string pattern,
        string mode,
        int maxResults,
        CancellationToken cancellationToken = default)
    {
        var started = System.Diagnostics.Stopwatch.StartNew();
        var cap = Math.Clamp(maxResults, 1, 100);

        if (!_fs.IsAllowed(root, out var resolved) || !Directory.Exists(resolved))
        {
            return new SearchResult(false, "E_PATH_DENIED", Array.Empty<SearchHit>(), false, started.ElapsedMilliseconds);
        }

        var byContent = string.Equals(mode, "content", StringComparison.OrdinalIgnoreCase);

        System.Text.RegularExpressions.Regex? matcher = null;
        if (byContent)
        {
            try
            {
                matcher = new System.Text.RegularExpressions.Regex(
                    pattern,
                    System.Text.RegularExpressions.RegexOptions.IgnoreCase
                        | System.Text.RegularExpressions.RegexOptions.CultureInvariant,
                    TimeSpan.FromSeconds(1));
            }
            catch (ArgumentException)
            {
                return new SearchResult(false, "E_BAD_PATTERN", Array.Empty<SearchHit>(), false, started.ElapsedMilliseconds);
            }
        }

        var hits = new List<SearchHit>();
        var truncated = false;
        var timedOut = false;

        var pending = new Stack<(string Path, int Depth)>();
        pending.Push((resolved, 0));

        while (pending.Count > 0)
        {
            if (cancellationToken.IsCancellationRequested)
            {
                timedOut = true;
                break;
            }

            if (started.Elapsed > Budget)
            {
                timedOut = true;
                break;
            }

            var (directory, depth) = pending.Pop();

            if (depth > 12)
            {
                // Deep enough that the walk is not the person's files any more.
                continue;
            }

            using var pins = _fs.PinDirectory(directory);
            if (pins is null)
            {
                if (depth == 0) return new SearchResult(false, "E_PATH_DENIED", hits, false, started.ElapsedMilliseconds);
                continue;
            }
            IEnumerable<FileSystemInfo> children;
            try
            {
                children = new DirectoryInfo(directory).EnumerateFileSystemInfos();
            }
            catch (UnauthorizedAccessException)
            {
                continue;
            }
            catch (IOException)
            {
                continue;
            }

            foreach (var child in children)
            {
                if (started.Elapsed > Budget)
                {
                    timedOut = true;
                    break;
                }

                if (child is DirectoryInfo subdirectory)
                {
                    if (Skipped.Contains(subdirectory.Name))
                    {
                        continue;
                    }

                    if ((subdirectory.Attributes & FileAttributes.ReparsePoint) != 0)
                    {
                        // A junction or symlink can leave the roots without ever naming a path
                        // outside them, so it is not followed at all.
                        continue;
                    }

                    pending.Push((subdirectory.FullName, depth + 1));
                    continue;
                }

                if (child is not FileInfo file)
                {
                    continue;
                }

                if (!byContent)
                {
                    if (file.Name.Contains(pattern, StringComparison.OrdinalIgnoreCase))
                    {
                        hits.Add(new SearchHit(file.FullName, file.Name, file.Length, null, null));
                    }
                }
                else if ((file.Attributes & FileAttributes.ReparsePoint) != 0)
                {
                    // A file symlink is named inside the root but its bytes live wherever it points.
                    // Matching the name is fine; reading through it is not.
                }
                else if (file.Length <= MaxContentBytes)
                {
                    var match = MatchInFile(file, matcher!, cancellationToken);
                    if (match is not null)
                    {
                        hits.Add(match);
                    }
                }

                if (hits.Count >= cap)
                {
                    truncated = true;
                    break;
                }
            }

            if (truncated || timedOut)
            {
                break;
            }
        }

        if (timedOut && hits.Count == 0)
        {
            return new SearchResult(false, "E_TIMEOUT", Array.Empty<SearchHit>(), false, started.ElapsedMilliseconds);
        }

        return new SearchResult(true, null, hits, truncated || timedOut, started.ElapsedMilliseconds);
    }

    /// <summary>The first line that matches, with enough of it to recognise. Null when nothing matches.</summary>
    private SearchHit? MatchInFile(FileInfo file, System.Text.RegularExpressions.Regex matcher, CancellationToken cancellationToken)
    {
        try
        {
            using var stream = new FileStream(file.FullName, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);

            // The walk proved the directory is inside the roots; this proves the file the handle
            // actually opened is too. A symlink swapped in between is the difference.
            if (!_fs.IsHandleAllowed(stream.SafeFileHandle, file.FullName, out _))
            {
                return null;
            }
            using var reader = new StreamReader(stream, System.Text.Encoding.UTF8, detectEncodingFromByteOrderMarks: true);

            var lineNumber = 0;
            while (reader.ReadLine() is { } line)
            {
                lineNumber++;

                // One file can be 200,000 lines, and reading it is the longest thing this tool
                // does. Without a check here a cancel waits for the whole file.
                if ((lineNumber & 1023) == 0 && cancellationToken.IsCancellationRequested)
                {
                    return null;
                }

                if (lineNumber > 200_000)
                {
                    return null;
                }

                // A NUL byte in the first lines means this is not text; reading it as text would
                // produce matches nobody can use.
                if (lineNumber <= 8 && line.Contains('\0'))
                {
                    return null;
                }

                if (!matcher.IsMatch(line))
                {
                    continue;
                }

                var excerpt = line.Trim();
                if (excerpt.Length > MaxExcerpt)
                {
                    excerpt = excerpt[..MaxExcerpt];
                }

                return new SearchHit(file.FullName, file.Name, file.Length, lineNumber, excerpt);
            }
        }
        catch (UnauthorizedAccessException)
        {
            return null;
        }
        catch (IOException)
        {
            return null;
        }
        catch (System.Text.RegularExpressions.RegexMatchTimeoutException)
        {
            return null;
        }

        return null;
    }
}
