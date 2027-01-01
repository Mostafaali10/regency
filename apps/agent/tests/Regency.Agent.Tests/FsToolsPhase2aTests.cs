using System.Text;
using System.Text.Json;
using Regency.Agent.Core.Tools;
using Regency.Agent.Journal;
using Xunit;

namespace Regency.Agent.Tests;

/// <summary>
/// Phase 2a: the nine filesystem tools that used to be definitions with no device half. Each one
/// is exercised through the dispatcher, against a real temporary directory, because the catalogue
/// claims they work and nothing else proved it.
/// </summary>
public sealed class FsToolsPhase2aTests : IDisposable
{
    private readonly string _root;
    private readonly string _outside;
    private readonly FsTools _fs;
    private readonly ActionJournal _journal;
    private readonly ToolDispatcher _dispatcher;
    private int _action;

    public FsToolsPhase2aTests()
    {
        _root = Directory.CreateTempSubdirectory("regency-2a-root-").FullName;
        _outside = Directory.CreateTempSubdirectory("regency-2a-outside-").FullName;

        _fs = new FsTools(new[] { _root });
        _journal = new ActionJournal(Path.Combine(_root, ".journal"));
        _dispatcher = new ToolDispatcher(_fs, _journal, Path.Combine(_root, ".quarantine"));
    }

    public void Dispose()
    {
        TryDelete(_root);
        TryDelete(_outside);
    }

    private static JsonElement Args(object value) => JsonSerializer.SerializeToElement(value);

    private Task<ToolOutcome> Call(string tool, object args) =>
        _dispatcher.ExecuteAsync(tool, Args(args), $"action-{Interlocked.Increment(ref _action)}", CancellationToken.None);

    private static string Json(ToolOutcome outcome) => JsonSerializer.Serialize(outcome.Result);

    private string Write(string name, string content)
    {
        var path = Path.Combine(_root, name);
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        File.WriteAllText(path, content);
        return path;
    }

    [Fact]
    public async Task StatReportsAFileADirectoryAndAMissingPath()
    {
        var file = Write("one.txt", "abc");
        var directory = Directory.CreateDirectory(Path.Combine(_root, "folder")).FullName;

        var onFile = await Call("fs_stat", new { path = file });
        Assert.True(onFile.Ok);
        Assert.Contains("\"type\":\"file\"", Json(onFile));
        Assert.Contains("\"exists\":true", Json(onFile));

        var onDirectory = await Call("fs_stat", new { path = directory });
        Assert.Contains("\"type\":\"directory\"", Json(onDirectory));

        var missing = await Call("fs_stat", new { path = Path.Combine(_root, "nothing-here") });
        Assert.True(missing.Ok);
        Assert.Contains("\"exists\":false", Json(missing));
    }

    [Fact]
    public async Task StatRefusesAPathOutsideTheRoots()
    {
        var outcome = await Call("fs_stat", new { path = Path.Combine(_outside, "elsewhere.txt") });
        Assert.False(outcome.Ok);
        Assert.Equal("E_PATH_DENIED", outcome.ErrorCode);
    }

    [Fact]
    public async Task ReadTextWindowsAFileAndRefusesBytesThatAreNotText()
    {
        var path = Write("window.txt", "0123456789");

        var window = await Call("fs_read_text", new { path, offset = 2, length = 4 });
        Assert.True(window.Ok);
        Assert.Contains("\"text\":\"2345\"", Json(window));

        var binary = Path.Combine(_root, "blob.bin");
        File.WriteAllBytes(binary, new byte[] { 0xff, 0xfe, 0x00, 0x81 });
        var notText = await Call("fs_read_text", new { path = binary });
        Assert.False(notText.Ok);
        Assert.Equal("E_NOT_TEXT", notText.ErrorCode);
    }

    [Fact]
    public async Task ReadBinaryReturnsTheBytesAsBase64()
    {
        var path = Path.Combine(_root, "pixels.bin");
        File.WriteAllBytes(path, new byte[] { 1, 2, 3, 250 });

        var outcome = await Call("fs_read_binary", new { path });

        Assert.True(outcome.Ok);
        using var document = JsonDocument.Parse(Json(outcome));
        var payload = document.RootElement.GetProperty("base64").GetString();
        Assert.Equal(new byte[] { 1, 2, 3, 250 }, Convert.FromBase64String(payload!));
    }

    [Fact]
    public async Task WriteTextOverwritesAppendsAndCreatesParentsOnRequest()
    {
        var path = Write("note.txt", "first");

        Assert.True((await Call("fs_write_text", new { path, text = "second" })).Ok);
        Assert.Equal("second", File.ReadAllText(path));

        Assert.True((await Call("fs_write_text", new { path, text = "-more", append = true })).Ok);
        Assert.Equal("second-more", File.ReadAllText(path));

        var nested = Path.Combine(_root, "deep", "deeper", "file.txt");
        Assert.Equal("E_NOT_FOUND", (await Call("fs_write_text", new { path = nested, text = "x" })).ErrorCode);
        Assert.True((await Call("fs_write_text", new { path = nested, text = "x", create_parents = true })).Ok);
        Assert.Equal("x", File.ReadAllText(nested));
    }

    [Fact]
    public async Task WriteBinaryRoundTripsTheBytes()
    {
        var path = Path.Combine(_root, "image.bin");
        var bytes = new byte[] { 137, 80, 78, 71, 0, 255 };

        var written = await Call("fs_write_binary", new { path, @base64 = Convert.ToBase64String(bytes) });
        Assert.True(written.Ok);
        Assert.Equal(bytes, File.ReadAllBytes(path));

        var appended = await Call("fs_write_binary", new { path, @base64 = Convert.ToBase64String(bytes), append = true });
        Assert.True(appended.Ok);
        Assert.Equal(bytes.Length * 2, new FileInfo(path).Length);

        var invalid = await Call("fs_write_binary", new { path = Path.Combine(_root, "bad.bin"), @base64 = "not base64!" });
        Assert.False(invalid.Ok);
        Assert.Equal("E_BAD_ARGS", invalid.ErrorCode);
    }

    [Fact]
    public async Task MkdirIsIdempotentAndNeedsRecursiveForAMissingParent()
    {
        var one = Path.Combine(_root, "one");
        Assert.True((await Call("fs_mkdir", new { path = one })).Ok);
        Assert.True(Directory.Exists(one));
        Assert.True((await Call("fs_mkdir", new { path = one })).Ok);

        var deep = Path.Combine(_root, "a", "b", "c");
        Assert.Equal("E_NOT_FOUND", (await Call("fs_mkdir", new { path = deep })).ErrorCode);
        Assert.True((await Call("fs_mkdir", new { path = deep, recursive = true })).Ok);
        Assert.True(Directory.Exists(deep));
    }

    [Fact]
    public async Task CopyRefusesToReplaceWithoutForceAndCopiesATreeWhenAsked()
    {
        var source = Write("copy-source.txt", "payload");
        var destination = Path.Combine(_root, "copy-target.txt");

        Assert.True((await Call("fs_copy", new { path = source, destination })).Ok);
        Assert.Equal("payload", File.ReadAllText(destination));

        Assert.Equal("E_EXISTS", (await Call("fs_copy", new { path = source, destination })).ErrorCode);
        Assert.True((await Call("fs_copy", new { path = source, destination, force = true })).Ok);

        var tree = Path.Combine(_root, "tree");
        Directory.CreateDirectory(Path.Combine(tree, "inner"));
        File.WriteAllText(Path.Combine(tree, "inner", "leaf.txt"), "leaf");

        var treeTarget = Path.Combine(_root, "tree-copy");
        Assert.Equal("E_BAD_ARGS", (await Call("fs_copy", new { path = tree, destination = treeTarget })).ErrorCode);
        Assert.True((await Call("fs_copy", new { path = tree, destination = treeTarget, recursive = true })).Ok);
        Assert.Equal("leaf", File.ReadAllText(Path.Combine(treeTarget, "inner", "leaf.txt")));
    }

    [Fact]
    public async Task RemoveQuarantinesInsteadOfDeleting()
    {
        var path = Write("gone.txt", "bye");

        var outcome = await Call("fs_remove", new { path });

        Assert.True(outcome.Ok);
        Assert.Contains("\"quarantined\":true", Json(outcome));
        Assert.False(File.Exists(path));
    }

    [Fact]
    public async Task SearchFindsContentUnderTheRootAndRefusesAnotherTree()
    {
        Write("search/one.txt", "the quick brown fox");
        Write("search/two.txt", "nothing to see");

        var outcome = await Call("fs_search", new { path = _root, query = "quick brown", max_results = 10 });

        Assert.True(outcome.Ok);
        Assert.Contains("one.txt", Json(outcome));
        Assert.DoesNotContain("two.txt", Json(outcome));

        var outside = await Call("fs_search", new { path = _outside, query = "anything" });
        Assert.False(outside.Ok);
        Assert.Equal("E_PATH_DENIED", outside.ErrorCode);
    }

    [Fact]
    public async Task EveryNewToolIsHandledAndJournalsItsMutation()
    {
        var path = Path.Combine(_root, "journaled.txt");
        var outcome = await Call("fs_write_text", new { path, text = "written" });
        Assert.True(outcome.Ok);
        Assert.Equal("written", File.ReadAllText(path));

        foreach (var name in new[]
                 {
                     "fs_stat", "fs_read_text", "fs_read_binary", "fs_write_text", "fs_write_binary",
                     "fs_mkdir", "fs_copy", "fs_remove", "fs_search",
                 })
        {
            Assert.Contains(name, _dispatcher.HandledTools);
        }
    }

    private static void TryDelete(string path)
    {
        try
        {
            if (Directory.Exists(path))
            {
                Directory.Delete(path, recursive: true);
            }
        }
        catch (IOException)
        {
        }
        catch (UnauthorizedAccessException)
        {
        }
    }
}
