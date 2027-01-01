using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Regency.Agent.Journal;

public enum JournalState
{
    InProgress,
    Done,

    /// <summary>
    /// The run stopped while this action was reserved, so whether it happened is not known. This is
    /// deliberately not Failed: Failed says the action did not run, and after a process dies
    /// between the reservation and the side effect nobody can say that. The caller is told the
    /// outcome is unknown, and the id is never replayed.
    /// </summary>
    Unknown,

    Failed,
}

public sealed record JournalEntry(
    string ActionId,
    JournalState State,
    DateTimeOffset StartedAt,
    DateTimeOffset? FinishedAt,
    string? Detail);

/// <summary>
/// The guarded-action journal. Every call that changes the machine is reserved here, and the
/// entry is flushed to disk, before the side effect happens. If the process dies mid-action,
/// the next start marks that entry Unknown and nothing replays it.
///
/// The file name is the SHA-256 of the action id, so an action id cannot be used to walk
/// outside the journal directory.
/// </summary>
public sealed class ActionJournal
{
    private static readonly JsonSerializerOptions SerializerOptions = new(JsonSerializerDefaults.Web)
    {
        WriteIndented = true,
        Converters = { new JsonStringEnumConverter(JsonNamingPolicy.CamelCase) },
    };

    private readonly string _directory;

    public ActionJournal(string directory)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(directory);
        _directory = Path.GetFullPath(directory);
        Directory.CreateDirectory(_directory);
        RecoveredInterrupted = RecoverInterrupted();
    }

    /// <summary>Entries that were in progress when the last run stopped.</summary>
    public int RecoveredInterrupted { get; }

    public string DirectoryPath => _directory;

    /// <summary>Reserves an action. Refuses an id that was already journaled, in any state.</summary>
    public JournalEntry Reserve(string actionId, string? detail = null)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(actionId);

        var path = PathFor(actionId);
        var entry = new JournalEntry(actionId, JournalState.InProgress, DateTimeOffset.UtcNow, null, detail);

        try
        {
            // CreateNew rather than "check File.Exists, then create". Two callers can both pass a
            // check and the loser would overwrite the winner's entry with its own timestamp; the
            // filesystem makes creation atomic, so exactly one reservation can win.
            WriteNew(path, entry);
        }
        catch (IOException)
        {
            // The winner may still hold the file open (FileShare.None), so reading it back can
            // fail too. That must not turn the refusal into an IOException escaping from here.
            JournalEntry? existing = null;
            try
            {
                existing = TryRead(path);
            }
            catch (IOException)
            {
                // Held by the writer that won; the refusal below still stands.
            }

            throw new InvalidOperationException(
                existing is null
                    ? $"action {actionId} could not be reserved; another writer holds the journal"
                    : $"action {actionId} was already journaled in state {existing.State}; use a new action id");
        }

        return entry;
    }

    public JournalEntry Commit(string actionId, string? detail = null) => Finish(actionId, JournalState.Done, detail);

    public JournalEntry Fail(string actionId, string? detail = null) => Finish(actionId, JournalState.Failed, detail);
    public JournalEntry MarkUnknown(string actionId) => Finish(actionId, JournalState.Unknown, "outcome uncertain");

    public JournalEntry? Query(string actionId)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(actionId);
        return TryRead(PathFor(actionId));
    }

    /// <summary>The path an action id maps to. Public so a test can assert the mapping.</summary>
    public string PathFor(string actionId)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(actionId);
        return Path.Combine(_directory, Key(actionId) + ".json");
    }

    /// <summary>SHA-256 of the action id, lower-case hex.</summary>
    public static string Key(string actionId)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(actionId);
        var hash = SHA256.HashData(Encoding.UTF8.GetBytes(actionId));
        return Convert.ToHexString(hash).ToLowerInvariant();
    }

    private JournalEntry Finish(string actionId, JournalState state, string? detail)
    {
        var path = PathFor(actionId);
        var existing = TryRead(path)
            ?? throw new InvalidOperationException($"action {actionId} was never reserved");

        if (existing.State != JournalState.InProgress)
        {
            throw new InvalidOperationException($"action {actionId} is already {existing.State}");
        }

        var entry = existing with
        {
            State = state,
            FinishedAt = DateTimeOffset.UtcNow,
            // The reservation's detail says which tool with which arguments took this id; the
            // outcome is appended rather than replacing it, so the entry still answers
            // "was this the same call?" after it has finished.
            Detail = detail is null
                ? existing.Detail
                : existing.Detail is null
                    ? detail
                    : $"{existing.Detail} -> {detail}",
        };

        Write(path, entry);
        return entry;
    }

    /// <summary>
    /// Fail closed on startup: anything still InProgress belongs to a run that stopped before it
    /// finished. Whether its side effect happened is unknown, so that is what the entry says, and
    /// the id is never replayed.
    /// </summary>
    private int RecoverInterrupted()
    {
        var recovered = 0;

        foreach (var file in Directory.EnumerateFiles(_directory, "*.json"))
        {
            JournalEntry? entry;

            try
            {
                entry = TryRead(file);
            }
            catch (JsonException)
            {
                // A corrupt file still blocks its action id, because Reserve refuses an existing
                // file. Nothing is replayed; the operator sees the entry on disk.
                continue;
            }

            if (entry is null || entry.State != JournalState.InProgress)
            {
                continue;
            }

            Write(file, entry with
            {
                State = JournalState.Unknown,
                FinishedAt = DateTimeOffset.UtcNow,
                Detail = "interrupted before completion; whether it ran is unknown, and it is not replayed",
            });

            recovered++;
        }

        return recovered;
    }

    private static JournalEntry? TryRead(string path)
    {
        if (!File.Exists(path))
        {
            return null;
        }

        using var stream = File.OpenRead(path);
        return JsonSerializer.Deserialize<JournalEntry>(stream, SerializerOptions);
    }

    private static void Write(string path, JournalEntry entry) => WriteEntry(path, entry, FileMode.Create);

    /// <summary>Create a file that must not already exist. Throws IOException when it does.</summary>
    private static void WriteNew(string path, JournalEntry entry) => WriteEntry(path, entry, FileMode.CreateNew);

    private static void WriteEntry(string path, JournalEntry entry, FileMode mode)
    {
        var bytes = JsonSerializer.SerializeToUtf8Bytes(entry, SerializerOptions);

        // WriteThrough plus Flush(true) puts the bytes on the device before the side effect runs.
        using var stream = new FileStream(
            path,
            mode,
            FileAccess.Write,
            FileShare.None,
            bufferSize: 4096,
            FileOptions.WriteThrough);

        stream.Write(bytes);
        stream.Flush(flushToDisk: true);
    }
}
