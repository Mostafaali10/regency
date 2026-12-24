using Regency.Agent.Journal;
using Xunit;

namespace Regency.Agent.Tests;

public sealed class JournalTests : IDisposable
{
    private readonly string _directory =
        Path.Combine(Path.GetTempPath(), "regency-journal-tests", Guid.NewGuid().ToString("n"));

    [Fact]
    public void Reserve_then_query_reports_in_progress()
    {
        var journal = new ActionJournal(_directory);

        journal.Reserve("action-1");
        var entry = journal.Query("action-1");

        Assert.NotNull(entry);
        Assert.Equal(JournalState.InProgress, entry.State);
        Assert.Null(entry.FinishedAt);
    }

    [Fact]
    public void Commit_then_query_reports_done()
    {
        var journal = new ActionJournal(_directory);

        journal.Reserve("action-2");
        journal.Commit("action-2", "wrote report.txt");
        var entry = journal.Query("action-2");

        Assert.NotNull(entry);
        Assert.Equal(JournalState.Done, entry.State);
        Assert.NotNull(entry.FinishedAt);
        Assert.Equal("wrote report.txt", entry.Detail);
    }

    [Fact]
    public void An_action_id_cannot_be_reserved_twice()
    {
        var journal = new ActionJournal(_directory);

        journal.Reserve("action-3");
        journal.Commit("action-3");

        Assert.Throws<InvalidOperationException>(() => journal.Reserve("action-3"));
    }

    [Fact]
    public void Two_reservations_of_the_same_action_cannot_both_win()
    {
        var journal = new ActionJournal(_directory);
        var wins = 0;
        var refusals = 0;

        Parallel.For(0, 16, _ =>
        {
            try
            {
                journal.Reserve("racing-action");
                Interlocked.Increment(ref wins);
            }
            catch (InvalidOperationException)
            {
                Interlocked.Increment(ref refusals);
            }
        });

        // The check-then-create version let several callers through; creation is atomic now.
        Assert.Equal(1, wins);
        Assert.Equal(15, refusals);
    }

    /// <summary>
    /// The process died between the reservation and the side effect. The entry must not claim the
    /// action failed, because nobody knows whether it ran; it says unknown, and the id stays spent.
    /// </summary>
    [Fact]
    public void An_interrupted_entry_is_unknown_on_the_next_start_and_is_never_replayed()
    {
        var first = new ActionJournal(_directory);
        first.Reserve("action-4", "fs_write {path}");

        var second = new ActionJournal(_directory);
        var entry = second.Query("action-4");

        Assert.NotNull(entry);
        Assert.Equal(JournalState.Unknown, entry.State);
        Assert.NotNull(entry.FinishedAt);
        Assert.Contains("unknown", entry.Detail);
        Assert.Equal(1, second.RecoveredInterrupted);
        Assert.Throws<InvalidOperationException>(() => second.Reserve("action-4"));
        Assert.Equal(1, second.RecoveredInterrupted);
    }

    [Fact]
    public void The_file_name_is_the_sha256_of_the_action_id()
    {
        var journal = new ActionJournal(_directory);
        var path = journal.PathFor("action-5");

        Assert.Equal(ActionJournal.Key("action-5") + ".json", Path.GetFileName(path));
    }

    public void Dispose()
    {
        if (Directory.Exists(_directory))
        {
            Directory.Delete(_directory, recursive: true);
        }
    }
}
