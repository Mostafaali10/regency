using Xunit;
using System.Text.Json;
using Regency.Agent.Core.Channel;
using Regency.Agent.Core.Tools;
using Regency.Agent.Journal;

namespace Regency.Agent.Tests;

/// <summary>
/// The write the machine answered itself.
///
/// D19 lets a write whose target does not exist run without a window, because there is nothing to
/// replace. That reasoning only holds at the instant the policy looked: a file created between the
/// check and the move is exactly the thing a person wanted to be asked about, and it must not be
/// replaced by a call nobody approved. A person's own click still replaces what it named.
/// </summary>
public sealed class AutoApprovedWriteTests : IDisposable
{
    private readonly string _root;
    private readonly FsTools _fs;
    private readonly ToolDispatcher _dispatcher;

    public AutoApprovedWriteTests()
    {
        _root = Path.Combine(Path.GetTempPath(), $"regency-autowrite-{Guid.NewGuid():N}");
        Directory.CreateDirectory(_root);

        _fs = new FsTools(new[] { _root });
        _dispatcher = new ToolDispatcher(
            _fs,
            new ActionJournal(Path.Combine(_root, ".journal")),
            Path.Combine(_root, ".quarantine"));
    }

    public void Dispose()
    {
        try
        {
            Directory.Delete(_root, recursive: true);
        }
        catch (IOException)
        {
        }
    }

    private static JsonElement Args(object shape) => JsonSerializer.SerializeToElement(shape);

    private static ApprovalToken Token(string actionId, bool automatic) =>
        new("approval-1", "request-1", actionId, DateTimeOffset.UtcNow.AddSeconds(60), automatic);

    [Fact]
    public async Task AnAutomaticApprovalWritesAFileThatIsNotThere()
    {
        var path = Path.Combine(_root, "new.txt");

        var outcome = await _dispatcher.ExecuteAsync(
            "fs_write",
            Args(new { path, content = "first", mode = "overwrite" }),
            "action-1",
            Token("action-1", automatic: true),
            CancellationToken.None);

        Assert.True(outcome.Ok);
        Assert.Equal("first", File.ReadAllText(path));
    }

    [Fact]
    public async Task AFileThatAppearedAfterThePolicyWasConsultedIsNotReplaced()
    {
        var path = Path.Combine(_root, "appeared.txt");

        // The policy said "nothing is here, no window needed". Something created the file before
        // the write landed, and the call has no consent to replace it.
        File.WriteAllText(path, "written by someone else");

        var outcome = await _dispatcher.ExecuteAsync(
            "fs_write",
            Args(new { path, content = "overwritten without a window", mode = "overwrite" }),
            "action-2",
            Token("action-2", automatic: true),
            CancellationToken.None);

        Assert.False(outcome.Ok);
        Assert.Equal("E_EXISTS", outcome.ErrorCode);
        Assert.Equal("written by someone else", File.ReadAllText(path));
    }

    [Fact]
    public async Task APersonsApprovalStillReplacesWhatItNamed()
    {
        var path = Path.Combine(_root, "named.txt");
        File.WriteAllText(path, "old");

        var outcome = await _dispatcher.ExecuteAsync(
            "fs_write",
            Args(new { path, content = "new", mode = "overwrite" }),
            "action-3",
            Token("action-3", automatic: false),
            CancellationToken.None);

        Assert.True(outcome.Ok);
        Assert.Equal("new", File.ReadAllText(path));
    }
}
