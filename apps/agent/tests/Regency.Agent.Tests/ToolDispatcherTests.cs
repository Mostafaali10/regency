using System.Text;
using System.Text.Json;
using Regency.Agent.Core.Tools;
using Regency.Agent.Journal;
using Xunit;

namespace Regency.Agent.Tests;

/// <summary>
/// The device half of a tool call, against a real temporary directory. These are the tests the
/// third audit said did not exist: the server-side suites use a fake device, so nothing proved
/// that FsTools and ToolDispatcher behave as the catalogue claims.
/// </summary>
public sealed class ToolDispatcherTests : IDisposable
{
    private readonly string _root;
    private readonly string _outside;
    private readonly FsTools _fs;
    private readonly ActionJournal _journal;
    private readonly ToolDispatcher _dispatcher;

    public ToolDispatcherTests()
    {
        _root = Directory.CreateTempSubdirectory("regency-root-").FullName;
        _outside = Directory.CreateTempSubdirectory("regency-outside-").FullName;

        _fs = new FsTools(new[] { _root });
        _journal = new ActionJournal(Path.Combine(_root, ".journal"));
        _dispatcher = new ToolDispatcher(_fs, _journal);
    }

    public void Dispose()
    {
        TryDelete(_root);
        TryDelete(_outside);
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
            // A temp directory that will not delete is not a test failure.
        }
    }

    private static JsonElement Args(object value) =>
        JsonSerializer.SerializeToElement(value);

    private string WriteFile(string name, string content)
    {
        var path = Path.Combine(_root, name);
        File.WriteAllText(path, content);
        return path;
    }

    [Fact]
    public async Task ReadsATextFileInsideTheRoots()
    {
        var path = WriteFile("notes.txt", "hello from the device");

        var outcome = await _dispatcher.ExecuteAsync("fs_read", Args(new { path }), "action-1", CancellationToken.None);

        Assert.True(outcome.Ok);
        var json = JsonSerializer.Serialize(outcome.Result);
        Assert.Contains("hello from the device", json);
    }

    [Fact]
    public async Task RefusesAPathOutsideTheRoots()
    {
        var path = Path.Combine(_outside, "secret.txt");
        File.WriteAllText(path, "not yours");

        var outcome = await _dispatcher.ExecuteAsync("fs_read", Args(new { path }), "action-2", CancellationToken.None);

        Assert.False(outcome.Ok);
        Assert.Equal("E_PATH_DENIED", outcome.ErrorCode);
    }

    [Fact]
    public async Task ReadsBinaryContentAsBase64RatherThanFailingAsText()
    {
        var path = Path.Combine(_root, "image.bin");
        var bytes = new byte[] { 0x89, 0x50, 0x4E, 0x47, 0x00, 0xFF, 0x10 };
        File.WriteAllBytes(path, bytes);

        var outcome = await _dispatcher.ExecuteAsync(
            "fs_read",
            Args(new { path, encoding = "base64" }),
            "action-3",
            CancellationToken.None);

        Assert.True(outcome.Ok);

        var base64 = JsonSerializer.Serialize(outcome.Result);
        Assert.Contains(Convert.ToBase64String(bytes), base64);
    }

    [Fact]
    public async Task RefusesToDecodeBinaryAsUtf8()
    {
        var path = Path.Combine(_root, "image.bin");
        File.WriteAllBytes(path, new byte[] { 0xFF, 0xFE, 0x00 });

        var outcome = await _dispatcher.ExecuteAsync("fs_read", Args(new { path }), "action-4", CancellationToken.None);

        Assert.False(outcome.Ok);
        Assert.Equal("E_NOT_TEXT", outcome.ErrorCode);
    }

    [Fact]
    public async Task ClampsTheByteCapToTheCataloguesLimit()
    {
        // Larger than the catalogue's 1 MiB cap, which is what the caller's 50 MB request is
        // clamped down to. Without the clamp this file would have been read.
        var path = WriteFile("big.txt", new string('x', (1024 * 1024) + 16));

        var outcome = await _dispatcher.ExecuteAsync(
            "fs_read",
            Args(new { path, max_bytes = 50_000_000 }),
            "action-5",
            CancellationToken.None);

        Assert.False(outcome.Ok);
        Assert.Equal("E_RANGE_TOO_LARGE", outcome.ErrorCode);
    }

    [Fact]
    public async Task ListsADirectoryInsideTheRoots()
    {
        WriteFile("one.txt", "1");

        var outcome = await _dispatcher.ExecuteAsync("fs_list", Args(new { path = _root }), "action-6", CancellationToken.None);

        Assert.True(outcome.Ok);
        Assert.Contains("one.txt", JsonSerializer.Serialize(outcome.Result));
    }

    [Fact]
    public async Task RefusesAListingOutsideTheRoots()
    {
        var outcome = await _dispatcher.ExecuteAsync("fs_list", Args(new { path = _outside }), "action-7", CancellationToken.None);

        Assert.False(outcome.Ok);
        Assert.Equal("E_PATH_DENIED", outcome.ErrorCode);
    }

    [Fact]
    public async Task RefusesToChangeTheMachineUntilTheApprovalWindowExists()
    {
        var path = Path.Combine(_root, "written.txt");

        var outcome = await _dispatcher.ExecuteAsync(
            "fs_write",
            Args(new { path, content = "x" }),
            "action-8",
            CancellationToken.None);

        Assert.False(outcome.Ok);
        Assert.Equal("E_APPROVAL_REQUIRED", outcome.ErrorCode);
        // And nothing was written, which is the part that matters.
        Assert.False(File.Exists(path));
    }

    [Fact]
    public async Task JournalsAMutatingCallAndRefusesToReuseItsActionId()
    {
        var path = Path.Combine(_root, "written.txt");

        var first = await _dispatcher.ExecuteAsync(
            "fs_write",
            Args(new { path, content = "x" }),
            "action-9",
            CancellationToken.None);
        Assert.Equal("E_APPROVAL_REQUIRED", first.ErrorCode);

        // The reservation happened before the refusal, so the id is spent and the entry says which
        // call it was.
        var entry = _journal.Query("action-9");
        Assert.NotNull(entry);
        Assert.Equal(JournalState.Failed, entry!.State);
        Assert.Contains("fs_write", entry.Detail);

        var second = await _dispatcher.ExecuteAsync(
            "fs_write",
            Args(new { path, content = "different content" }),
            "action-9",
            CancellationToken.None);

        Assert.False(second.Ok);
        Assert.Equal("E_ACTION_REPLAYED", second.ErrorCode);
    }

    [Fact]
    public async Task DoesNotJournalReadOnlyCalls()
    {
        var path = WriteFile("read-me.txt", "text");

        await _dispatcher.ExecuteAsync("fs_read", Args(new { path }), "action-10", CancellationToken.None);

        Assert.Null(_journal.Query("action-10"));
    }

    [Fact]
    public async Task RefusesAnUnknownTool()
    {
        var outcome = await _dispatcher.ExecuteAsync("format_disk", Args(new { }), "action-11", CancellationToken.None);

        Assert.False(outcome.Ok);
        Assert.Equal("E_UNKNOWN_TOOL", outcome.ErrorCode);
    }

    [Fact]
    public async Task NeverPutsALocalPathInAnErrorMessage()
    {
        // A directory where a file is expected produces a .NET exception in the read path; the
        // message must not carry the machine's directory layout back to the server.
        var directory = Path.Combine(_root, "a-directory");
        Directory.CreateDirectory(directory);

        var outcome = await _dispatcher.ExecuteAsync("fs_read", Args(new { path = directory }), "action-12", CancellationToken.None);

        Assert.False(outcome.Ok);
        Assert.DoesNotContain(_root, outcome.ErrorMessage ?? string.Empty);
    }
}
