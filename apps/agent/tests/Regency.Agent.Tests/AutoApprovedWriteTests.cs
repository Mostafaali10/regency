using Xunit;
using System.Text.Json;
using Regency.Agent.Core.Channel;
using Regency.Agent.Core.Tools;
using Regency.Agent.Journal;

namespace Regency.Agent.Tests;

/// <summary>
/// The write the machine answered itself.
///
/// D19 only permits unattended data creation within the configured workspace.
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

        Directory.CreateDirectory(Workspace);
        _fs = new FsTools(new[] { _root }, Workspace);
        _dispatcher = new ToolDispatcher(
            _fs,
            new ActionJournal(Path.Combine(_root, ".journal")),
            Path.Combine(_root, ".quarantine"));
    }

    private string Workspace => Path.Combine(_root, "data");

    [Theory]
    [InlineData("outside.txt")]
    [InlineData("data/start.cmd")]
    [InlineData("data/settings.ini")]
    [InlineData("data/sub/file.txt")]
    [InlineData("data/name.txt:stream.txt")]
    public async Task D06_AutomaticTokenCannotBypassWorkspace(string name)
    {
        var path = Path.Combine(_root, name);
        var result = await _dispatcher.ExecuteAsync("fs_write",
            Args(new { path, content = "hello", mode = "create", create_dirs = true }),
            "blocked", Token("blocked", true), CancellationToken.None);
        Assert.False(result.Ok);
        Assert.False(File.Exists(path));
    }

    [Fact]
    public async Task D06_AutomaticTokenNeverAllowsDeletion()
    {
        var path = Path.Combine(Workspace, "keep.txt");
        File.WriteAllText(path, "keep");
        var outcome = await _dispatcher.ExecuteAsync("fs_delete", Args(new { path }),
            "delete", Token("delete", true), CancellationToken.None);
        Assert.Equal("E_APPROVAL_REQUIRED", outcome.ErrorCode);
        Assert.True(File.Exists(path));
    }

    [Fact]
    public async Task D06_ConcurrentCreatesShareUtf8Quota()
    {
        using (var file = File.Create(Path.Combine(Workspace, "base.txt"))) file.SetLength(10 * 1024 * 1024 - 3);
        var writes = await Task.WhenAll(new[] { "one.txt", "two.txt" }.Select(name =>
            _fs.WriteAsync(Path.Combine(Workspace, name), "é", "overwrite", false, mayReplace: false)));
        Assert.Single(writes, write => write.Ok);
        Assert.Equal(2, Directory.GetFiles(Workspace).Length);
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
        var path = Path.Combine(Workspace, "new.txt");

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
        var path = Path.Combine(Workspace, "appeared.txt");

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
