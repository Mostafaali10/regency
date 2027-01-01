using Xunit;
using System.Text.Json;
using Regency.Agent.Core.Tools;
using Regency.Agent.Journal;

namespace Regency.Agent.Tests;

/// <summary>
/// What each write mode does to a file that is already there, and to the workspace quota.
///
/// Nothing asks a person before a write runs (D29), so the mode is the only thing left that
/// decides whether an existing file can be replaced: a caller that means "do not clobber" says
/// so with mode "create" and is answered with E_EXISTS.
/// </summary>
public sealed class WriteModesTests : IDisposable
{
    private readonly string _root;
    private readonly FsTools _fs;
    private readonly ToolDispatcher _dispatcher;

    public WriteModesTests()
    {
        _root = Path.Combine(Path.GetTempPath(), $"regency-writemodes-{Guid.NewGuid():N}");
        Directory.CreateDirectory(_root);

        Directory.CreateDirectory(Workspace);
        _fs = new FsTools(new[] { _root }, Workspace);
        _dispatcher = new ToolDispatcher(
            _fs,
            new ActionJournal(Path.Combine(_root, ".journal")),
            Path.Combine(_root, ".quarantine"));
    }

    private string Workspace => Path.Combine(_root, "data");

    [Fact]
    public async Task OverwriteReplacesAnExistingFileWithoutAPrompt()
    {
        var path = Path.Combine(Workspace, "named.txt");
        File.WriteAllText(path, "old");

        var outcome = await _dispatcher.ExecuteAsync(
            "fs_write",
            Args(new { path, content = "new", mode = "overwrite" }),
            "action-3",
            CancellationToken.None);

        Assert.True(outcome.Ok, outcome.ErrorMessage);
        Assert.Equal("new", File.ReadAllText(path));
    }

    [Fact]
    public async Task CreateRefusesToReplaceAnExistingFile()
    {
        var path = Path.Combine(Workspace, "taken.txt");
        File.WriteAllText(path, "the file that is already there");

        var outcome = await _dispatcher.ExecuteAsync(
            "fs_write",
            Args(new { path, content = "replacement", mode = "create" }),
            "action-4",
            CancellationToken.None);

        Assert.False(outcome.Ok);
        Assert.Equal("E_EXISTS", outcome.ErrorCode);
        Assert.Equal("the file that is already there", File.ReadAllText(path));
    }

    [Fact]
    public async Task AppendAddsToTheExistingFile()
    {
        var path = Path.Combine(Workspace, "log.txt");
        File.WriteAllText(path, "first");

        var outcome = await _dispatcher.ExecuteAsync(
            "fs_write",
            Args(new { path, content = "-second", mode = "append" }),
            "action-5",
            CancellationToken.None);

        Assert.True(outcome.Ok, outcome.ErrorMessage);
        Assert.Equal("first-second", File.ReadAllText(path));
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
}
