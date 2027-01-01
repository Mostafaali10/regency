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

    private static Task<ToolOutcome> Move(ToolDispatcher dispatcher, string path, string destination,
        string action = "move-action", bool parents = false) =>
        dispatcher.ExecuteAsync("fs_move", Args(new { path, destination, create_parents = parents }), action,
            new ApprovalToken("approval", "request", action, DateTimeOffset.UtcNow.AddMinutes(1)), CancellationToken.None);

    [Fact]
    public async Task MoveNeedsApprovalAndParentsAreOptInAndJournaled()
    {
        var path = Path.Combine(_root, "a.txt");
        var destination = Path.Combine(_root, "new", "b.txt");
        File.WriteAllText(path, "original");
        var args = Args(new { path, destination });
        Assert.Equal($"Move {path} to {destination}", Core.Channel.ApprovalSummary.Headline("fs_move", args));
        Assert.Equal("E_APPROVAL_REQUIRED", (await _dispatcher.ExecuteAsync(
            "fs_move", args, "no-click", null, CancellationToken.None)).ErrorCode);
        Assert.Equal("E_NOT_FOUND", (await Move(_dispatcher, path, destination, "no-parent")).ErrorCode);
        Assert.False(Directory.Exists(Path.GetDirectoryName(destination)));
        Assert.True((await Move(_dispatcher, path, destination, parents: true)).Ok);
        Assert.False(File.Exists(path));
        Assert.Equal("original", File.ReadAllText(destination));
        Assert.Equal(JournalState.Done, _journal.Query("move-action")?.State);
        Assert.Equal("E_ACTION_REPLAYED", (await Move(_dispatcher, path, destination, parents: true)).ErrorCode);
    }

    [Fact]
    public async Task MoveCannotReplaceOrCrossRootsOrVolumes()
    {
        var path = Path.Combine(_root, "source");
        var destination = Path.Combine(_root, "taken");
        File.WriteAllText(path, "source");
        File.WriteAllText(destination, "destination");
        Assert.Equal("E_EXISTS", (await Move(_dispatcher, path, destination)).ErrorCode);
        Assert.Equal("destination", File.ReadAllText(destination));
        var outside = Path.Combine(_outside, "target");
        var otherDrive = Path.GetPathRoot(_root) == @"Z:\" ? @"Y:\test" : @"Z:\test";
        var dispatcher = new ToolDispatcher(new FsTools(new[] { _root, _outside, otherDrive }), _journal);
        Assert.Equal("E_PATH_DENIED", (await Move(dispatcher, path, outside, "cross-root")).ErrorCode);
        Assert.Equal("E_PATH_DENIED", (await Move(dispatcher, path, Path.Combine(otherDrive, "target"), "cross-drive")).ErrorCode);
        Assert.Equal("source", File.ReadAllText(path));
        Assert.False(File.Exists(outside));
    }

    [Fact]
    public async Task MoveRejectsJunctionsAtEitherEnd()
    {
        var link = Path.Combine(_root, "jump");
        using var process = System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo("cmd.exe",
            $"/d /c mklink /J \"{link}\" \"{_outside}\"") { UseShellExecute = false, CreateNoWindow = true })!;
        Assert.True(process.WaitForExit(5000));
        Assert.Equal(0, process.ExitCode);
        try
        {
            var path = Path.Combine(_root, "a");
            File.WriteAllText(path, "inside");
            File.WriteAllText(Path.Combine(_outside, "b"), "outside");
            Assert.Equal("E_PATH_DENIED", (await Move(_dispatcher, path, Path.Combine(link, "new", "a"), parents: true)).ErrorCode);
            Assert.Equal("E_PATH_DENIED", (await Move(_dispatcher, Path.Combine(link, "b"), path, "reverse")).ErrorCode);
            Assert.False(Directory.Exists(Path.Combine(_outside, "new")));
            Assert.Equal("inside", File.ReadAllText(path));
        }
        finally { Directory.Delete(link); }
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

    [Fact]
    public async Task AFileLargerThanTheCapIsRefusedUntilItIsAskedForInRanges()
    {
        var path = Path.Combine(_root, "big.bin");
        var bytes = new byte[FsTools.MaxReadBytes + 4096];
        for (var i = 0; i < bytes.Length; i++)
        {
            bytes[i] = (byte)(i % 251);
        }
        File.WriteAllBytes(path, bytes);

        // No offset: the whole file is wanted and it does not fit, so it is refused rather than
        // silently truncated.
        var whole = await _dispatcher.ExecuteAsync(
            "fs_read", Args(new { path, encoding = "base64" }), "action-big-1", null, CancellationToken.None);

        Assert.False(whole.Ok);
        Assert.Equal("E_RANGE_TOO_LARGE", whole.ErrorCode);

        var first = await _dispatcher.ExecuteAsync(
            "fs_read", Args(new { path, encoding = "base64", offset = 0 }), "action-big-2", null, CancellationToken.None);
        var second = await _dispatcher.ExecuteAsync(
            "fs_read", Args(new { path, encoding = "base64", offset = FsTools.MaxReadBytes }), "action-big-3", null, CancellationToken.None);

        Assert.True(first.Ok);
        Assert.True(second.Ok);

        var firstJson = JsonDocument.Parse(JsonSerializer.Serialize(first.Result)).RootElement;
        var secondJson = JsonDocument.Parse(JsonSerializer.Serialize(second.Result)).RootElement;

        var assembled = Convert.FromBase64String(firstJson.GetProperty("base64").GetString()!)
            .Concat(Convert.FromBase64String(secondJson.GetProperty("base64").GetString()!))
            .ToArray();

        // The two ranges put the file back together, and both carry the whole file's size and
        // digest, which is what lets a caller prove it has all of it.
        Assert.Equal(bytes, assembled);
        Assert.Equal(bytes.Length, firstJson.GetProperty("total_bytes").GetInt64());
        Assert.Equal(bytes.Length, secondJson.GetProperty("total_bytes").GetInt64());
        Assert.Equal(firstJson.GetProperty("sha256").GetString(), secondJson.GetProperty("sha256").GetString());
    }

    [Fact]
    public async Task ARangePastTheEndIsRefused()
    {
        var path = WriteFile("short.txt", "short");

        var outcome = await _dispatcher.ExecuteAsync(
            "fs_read", Args(new { path, offset = 100 }), "action-range-past", null, CancellationToken.None);

        Assert.False(outcome.Ok);
        Assert.Equal("E_RANGE_TOO_LARGE", outcome.ErrorCode);
    }

    [Fact]
    public async Task ARangesDigestIsTheFilesDigestAndFollowsAChange()
    {
        var path = Path.Combine(_root, "digest.bin");
        var bytes = new byte[FsTools.MaxReadBytes + 16];
        for (var i = 0; i < bytes.Length; i++)
        {
            bytes[i] = (byte)(i % 97);
        }
        File.WriteAllBytes(path, bytes);

        var expected = Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(bytes))
            .ToLowerInvariant();

        var whole = await _dispatcher.ExecuteAsync(
            "fs_read", Args(new { path, encoding = "base64", offset = 0 }), "action-digest-1", null, CancellationToken.None);
        Assert.True(whole.Ok);
        var firstJson = JsonDocument.Parse(JsonSerializer.Serialize(whole.Result)).RootElement;

        // The digest describes the file, not the range, and it is the real SHA-256 of the bytes.
        Assert.Equal(expected, firstJson.GetProperty("sha256").GetString());

        // A second range is answered from the remembered digest. If that memory were wrong, this is
        // the call that would show it.
        var second = await _dispatcher.ExecuteAsync(
            "fs_read", Args(new { path, encoding = "base64", offset = 8 }), "action-digest-2", null, CancellationToken.None);
        Assert.True(second.Ok);
        Assert.Equal(
            expected,
            JsonDocument.Parse(JsonSerializer.Serialize(second.Result)).RootElement.GetProperty("sha256").GetString());

        // Same length, different bytes. A digest remembered by length alone would be stale here, so
        // the write time has to be part of what the cache is keyed on.
        bytes[0] ^= 0xFF;
        File.WriteAllBytes(path, bytes);
        File.SetLastWriteTimeUtc(path, DateTime.UtcNow.AddMinutes(1));

        var changed = Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(bytes)).ToLowerInvariant();
        Assert.NotEqual(expected, changed);

        var third = await _dispatcher.ExecuteAsync(
            "fs_read", Args(new { path, encoding = "base64", offset = 0 }), "action-digest-3", null, CancellationToken.None);
        Assert.True(third.Ok);
        Assert.Equal(
            changed,
            JsonDocument.Parse(JsonSerializer.Serialize(third.Result)).RootElement.GetProperty("sha256").GetString());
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

        var outcome = await _dispatcher.ExecuteAsync("fs_read", Args(new { path }), "action-1", null, CancellationToken.None);

        Assert.True(outcome.Ok);
        var json = JsonSerializer.Serialize(outcome.Result);
        Assert.Contains("hello from the device", json);
    }

    [Fact]
    public async Task RefusesAPathOutsideTheRoots()
    {
        var path = Path.Combine(_outside, "secret.txt");
        File.WriteAllText(path, "not yours");

        var outcome = await _dispatcher.ExecuteAsync("fs_read", Args(new { path }), "action-2", null, CancellationToken.None);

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
            null, CancellationToken.None);

        Assert.True(outcome.Ok);

        var base64 = JsonSerializer.Serialize(outcome.Result);
        Assert.Contains(Convert.ToBase64String(bytes), base64);
    }

    [Fact]
    public async Task RefusesToDecodeBinaryAsUtf8()
    {
        var path = Path.Combine(_root, "image.bin");
        File.WriteAllBytes(path, new byte[] { 0xFF, 0xFE, 0x00 });

        var outcome = await _dispatcher.ExecuteAsync("fs_read", Args(new { path }), "action-4", null, CancellationToken.None);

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
            null, CancellationToken.None);

        Assert.False(outcome.Ok);
        Assert.Equal("E_RANGE_TOO_LARGE", outcome.ErrorCode);
    }

    [Fact]
    public async Task ListsADirectoryInsideTheRoots()
    {
        WriteFile("one.txt", "1");

        var outcome = await _dispatcher.ExecuteAsync("fs_list", Args(new { path = _root }), "action-6", null, CancellationToken.None);

        Assert.True(outcome.Ok);
        Assert.Contains("one.txt", JsonSerializer.Serialize(outcome.Result));
    }

    [Fact]
    public async Task RefusesAListingOutsideTheRoots()
    {
        var outcome = await _dispatcher.ExecuteAsync("fs_list", Args(new { path = _outside }), "action-7", null, CancellationToken.None);

        Assert.False(outcome.Ok);
        Assert.Equal("E_PATH_DENIED", outcome.ErrorCode);
    }

    [Fact]
    public async Task RefusesDeleteUntilTheApprovalWindowExists()
    {
        var path = Path.Combine(_root, "keep.txt");
        File.WriteAllText(path, "keep");
        var outcome = await _dispatcher.ExecuteAsync("fs_delete", Args(new { path }), "action-8", null, CancellationToken.None);
        Assert.False(outcome.Ok);
        Assert.Equal("E_APPROVAL_REQUIRED", outcome.ErrorCode);
        Assert.Equal("keep", File.ReadAllText(path));
        Assert.Equal(JournalState.Failed, _journal.Query("action-8")!.State);
    }

    [Fact]
    public async Task JournalsAMutatingCallAndRefusesToReuseItsActionId()
    {
        var path = Path.Combine(_root, "written.txt");

        var first = await _dispatcher.ExecuteAsync(
            "fs_write",
            Args(new { path, content = "x" }),
            "action-9",
            null, CancellationToken.None);
        Assert.True(first.Ok);
        var entry = _journal.Query("action-9");
        Assert.NotNull(entry);
        Assert.Equal(JournalState.Done, entry!.State);
        Assert.Contains("fs_write", entry.Detail);

        var second = await _dispatcher.ExecuteAsync(
            "fs_write",
            Args(new { path, content = "different content" }),
            "action-9",
            null, CancellationToken.None);

        Assert.False(second.Ok);
        Assert.Equal("E_ACTION_REPLAYED", second.ErrorCode);
    }

    [Fact]
    public async Task DoesNotJournalReadOnlyCalls()
    {
        var path = WriteFile("read-me.txt", "text");

        await _dispatcher.ExecuteAsync("fs_read", Args(new { path }), "action-10", null, CancellationToken.None);

        Assert.Null(_journal.Query("action-10"));
    }

    [Fact]
    public async Task RefusesAnUnknownTool()
    {
        var outcome = await _dispatcher.ExecuteAsync("format_disk", Args(new { }), "action-11", null, CancellationToken.None);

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

        var outcome = await _dispatcher.ExecuteAsync("fs_read", Args(new { path = directory }), "action-12", null, CancellationToken.None);

        Assert.False(outcome.Ok);
        Assert.DoesNotContain(_root, outcome.ErrorMessage ?? string.Empty);
    }

    private static ApprovalToken Approval(
        string actionId,
        string requestId = "req-1",
        TimeSpan? window = null) =>
        new(Guid.NewGuid().ToString(), requestId, actionId, DateTimeOffset.UtcNow.Add(window ?? TimeSpan.FromMinutes(1)));

    [Fact]
    public async Task WritesWithoutAnApproval()
    {
        var path = Path.Combine(_root, "written-without-approval.txt");

        var outcome = await _dispatcher.ExecuteAsync(
            "fs_write", Args(new { path, content = "no" }), "action-20", null, CancellationToken.None);
        Assert.True(outcome.Ok);
        Assert.Equal("no", File.ReadAllText(path));
    }

    [Fact]
    public async Task ADeleteNeedsAFreshApprovalForThisAction()
    {
        var path = Path.Combine(_root, "keep.txt");
        File.WriteAllText(path, "keep");
        var expired = await _dispatcher.ExecuteAsync("fs_delete", Args(new { path }), "expired",
            Approval("expired", window: TimeSpan.FromMinutes(-1)), CancellationToken.None);
        Assert.Equal("E_APPROVAL_EXPIRED", expired.ErrorCode);
        var mismatch = await _dispatcher.ExecuteAsync("fs_delete", Args(new { path }), "new",
            Approval("old"), CancellationToken.None);
        Assert.Equal("E_APPROVAL_MISMATCH", mismatch.ErrorCode);
        Assert.Equal("keep", File.ReadAllText(path));
    }

    [Fact]
    public async Task RefusesAWriteWithAnExpiredApproval()
    {
        var path = Path.Combine(_root, "written-after-expiry.txt");
        var expired = Approval("action-21", window: TimeSpan.FromMinutes(-1));

        var outcome = await _dispatcher.ExecuteAsync(
            "fs_write", Args(new { path, content = "late" }), "action-21", expired, CancellationToken.None);

        Assert.False(outcome.Ok);
        Assert.Equal("E_APPROVAL_EXPIRED", outcome.ErrorCode);
        Assert.False(File.Exists(path));
    }

    [Fact]
    public async Task RefusesAWriteWhoseApprovalWasGivenForAnotherAction()
    {
        // The plan's P4 criteria name this refusal, and it is the one an attacker would reach for:
        // a real approval, fresh and unexpired, obtained for a different call. The token names the
        // action it was minted for, so it is not consent for this one however fresh it is.
        var path = Path.Combine(_root, "written-with-another-actions-approval.txt");
        var forAnotherAction = Approval("action-23-other");

        var outcome = await _dispatcher.ExecuteAsync(
            "fs_write", Args(new { path, content = "no" }), "action-23", forAnotherAction, CancellationToken.None);

        Assert.False(outcome.Ok);
        Assert.Equal("E_APPROVAL_MISMATCH", outcome.ErrorCode);
        Assert.False(File.Exists(path));
    }

    [Fact]
    public async Task WritesAFileWithAnApproval()
    {
        var path = Path.Combine(_root, "approved.txt");

        var outcome = await _dispatcher.ExecuteAsync(
            "fs_write",
            Args(new { path, content = "written on the device" }),
            "action-22",
            Approval("action-22"),
            CancellationToken.None);

        Assert.True(outcome.Ok, outcome.ErrorMessage);
        Assert.Equal("written on the device", File.ReadAllText(path));
    }

    [Fact]
    public async Task QuarantinesADeleteInsteadOfDestroyingTheFile()
    {
        var path = WriteFile("to-delete.txt", "keep me somewhere");
        var quarantine = Path.Combine(_root, "quarantine");
        var dispatcher = new ToolDispatcher(_fs, _journal, quarantine);

        var outcome = await dispatcher.ExecuteAsync(
            "fs_delete", Args(new { path }), "action-23", Approval("action-23"), CancellationToken.None);

        Assert.True(outcome.Ok, outcome.ErrorMessage);
        Assert.False(File.Exists(path));

        var kept = Directory.EnumerateFileSystemEntries(quarantine, "*", SearchOption.AllDirectories).ToList();
        Assert.NotEmpty(kept);
        Assert.Contains(kept, entry => File.Exists(entry) && File.ReadAllText(entry) == "keep me somewhere");
    }

    [Fact]
    public async Task RefusesADeleteWithoutAnApproval()
    {
        var path = WriteFile("stays.txt", "still here");

        var outcome = await _dispatcher.ExecuteAsync(
            "fs_delete", Args(new { path }), "action-24", null, CancellationToken.None);

        Assert.False(outcome.Ok);
        Assert.Equal("E_APPROVAL_REQUIRED", outcome.ErrorCode);
        Assert.True(File.Exists(path));
    }

    [Fact]
    public async Task RunsAProgramWithAnApproval()
    {
        // No shell: the program and its arguments are separate values, so nothing in an argument
        // can become a second command.
        var program = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.System), "cmd.exe");

        var outcome = await _dispatcher.ExecuteAsync(
            "run_command",
            Args(new { program, args = new[] { "/c", "echo", "hello-from-device" }, cwd = _root, timeout_s = 15 }),
            "action-25",
            Approval("action-25"),
            CancellationToken.None);

        Assert.True(outcome.Ok, outcome.ErrorMessage);

        var json = JsonSerializer.Serialize(outcome.Result);
        Assert.Contains("hello-from-device", json);
        Assert.Contains("\"exit_code\":0", json);
    }

    [Fact]
    public async Task RunsWithoutAnApproval()
    {
        var program = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.System), "cmd.exe");

        var outcome = await _dispatcher.ExecuteAsync(
            "run_command",
            Args(new { program, args = new[] { "/c", "echo", "consented" }, cwd = _root }),
            "action-26",
            null,
            CancellationToken.None);
        Assert.True(outcome.Ok, outcome.ErrorCode);
    }

    [Fact]
    public async Task RefusesARunOutsideTheRoots()
    {
        var program = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.System), "cmd.exe");

        var outcome = await _dispatcher.ExecuteAsync(
            "run_command",
            Args(new { program, args = new[] { "/c", "echo", "nope" }, cwd = _outside }),
            "action-27",
            Approval("action-27"),
            CancellationToken.None);

        Assert.False(outcome.Ok);
        Assert.Equal("E_CWD_DENIED", outcome.ErrorCode);
    }

    [Fact]
    public async Task SearchesByFileNameUnderARoot()
    {
        WriteFile("budget-2026.txt", "numbers");
        WriteFile("notes.md", "words");

        var outcome = await _dispatcher.ExecuteAsync(
            "search_files", Args(new { root = _root, pattern = "budget" }), "action-30", null, CancellationToken.None);

        Assert.True(outcome.Ok, outcome.ErrorMessage);

        var json = JsonSerializer.Serialize(outcome.Result);
        Assert.Contains("budget-2026.txt", json);
        Assert.DoesNotContain("notes.md", json);
    }

    [Fact]
    public async Task SearchesInsideFileContentAndReportsTheLine()
    {
        WriteFile("log.txt", "first line\nthe needle is here\nlast line");

        var outcome = await _dispatcher.ExecuteAsync(
            "search_files",
            Args(new { root = _root, pattern = "needle", mode = "content" }),
            "action-31",
            null,
            CancellationToken.None);

        Assert.True(outcome.Ok, outcome.ErrorMessage);

        var json = JsonSerializer.Serialize(outcome.Result);
        Assert.Contains("\"line\":2", json);
        Assert.Contains("the needle is here", json);
    }

    [Fact]
    public async Task RefusesAPatternThatIsNotAValidExpression()
    {
        var outcome = await _dispatcher.ExecuteAsync(
            "search_files",
            Args(new { root = _root, pattern = "(", mode = "content" }),
            "action-32",
            null,
            CancellationToken.None);

        Assert.False(outcome.Ok);
        Assert.Equal("E_BAD_PATTERN", outcome.ErrorCode);
    }

    [Fact]
    public async Task RefusesASearchOutsideTheRoots()
    {
        var outcome = await _dispatcher.ExecuteAsync(
            "search_files", Args(new { root = _outside, pattern = "anything" }), "action-33", null, CancellationToken.None);

        Assert.False(outcome.Ok);
        Assert.Equal("E_PATH_DENIED", outcome.ErrorCode);
    }

    [Fact]
    public async Task ListsToTheRequestedDepthOnly()
    {
        var nested = Path.Combine(_root, "outer", "inner");
        Directory.CreateDirectory(nested);
        File.WriteAllText(Path.Combine(nested, "deep.txt"), "deep");

        var shallow = await _dispatcher.ExecuteAsync(
            "fs_list", Args(new { path = _root, depth = 1 }), "action-34", null, CancellationToken.None);

        var deep = await _dispatcher.ExecuteAsync(
            "fs_list", Args(new { path = _root, depth = 3 }), "action-35", null, CancellationToken.None);

        Assert.True(shallow.Ok, shallow.ErrorMessage);
        Assert.True(deep.Ok, deep.ErrorMessage);

        Assert.DoesNotContain("deep.txt", JsonSerializer.Serialize(shallow.Result));
        Assert.Contains("deep.txt", JsonSerializer.Serialize(deep.Result));
    }

    [Fact]
    public async Task SystemInfoReportsTheFieldsTheCataloguePromises()
    {
        var dispatcher = new ToolDispatcher(_fs, _journal, agentVersion: "9.9.9-test");

        var outcome = await dispatcher.ExecuteAsync("get_system_info", Args(new { }), "action-36", null, CancellationToken.None);

        Assert.True(outcome.Ok, outcome.ErrorMessage);

        var json = JsonSerializer.Serialize(outcome.Result);
        Assert.Contains("\"agent_version\":\"9.9.9-test\"", json);
        Assert.Contains("\"uptime_seconds\"", json);
        Assert.Contains("\"free_disk_bytes\"", json);
        Assert.Contains("\"runtime\"", json);
    }

    [Fact]
    public async Task AWriteThatSucceedsIsJournaledAsDone()
    {
        const string actionId = "action-done";
        var path = Path.Combine(_root, "done.txt");
        var approval = new ApprovalToken(
            "approval-1",
            "request-1",
            actionId,
            DateTimeOffset.UtcNow.AddMinutes(1));

        var outcome = await _dispatcher.ExecuteAsync(
            "fs_write",
            Args(new { path, content = "hello" }),
            actionId,
            approval,
            CancellationToken.None);

        Assert.True(outcome.Ok, outcome.ErrorCode);
        Assert.True(File.Exists(path));

        // The journal has to answer "did this run?" with Done. Before this the only writes to it
        // were the failure paths, so a successful write was recorded as an action that never
        // happened.
        var entry = _journal.Query(actionId);
        Assert.NotNull(entry);
        Assert.Equal(JournalState.Done, entry!.State);
    }

    [Fact]
    public async Task ACancelledWriteLeavesTheOldFileAsItWas()
    {
        // The cancel has to land before anything is cut down: an overwrite that truncated first
        // and then gave up would leave an empty file where the person's notes had been.
        var path = WriteFile("precious.txt", "the original bytes");
        using var cancelled = new CancellationTokenSource();
        await cancelled.CancelAsync();

        var outcome = await _dispatcher.ExecuteAsync(
            "fs_write",
            Args(new { path, content = "the replacement", mode = "overwrite" }),
            "action-40",
            Approval("action-40"),
            cancelled.Token);

        Assert.False(outcome.Ok);
        Assert.Equal("E_CANCELLED", outcome.ErrorCode);
        Assert.Equal("the original bytes", File.ReadAllText(path));
        Assert.Empty(Directory.EnumerateFiles(_root, "*.tmp", SearchOption.AllDirectories));
    }

    [Fact]
    public async Task ACancelledDeleteLeavesTheFileWhereItWas()
    {
        var path = WriteFile("keep-me.txt", "still here");
        using var cancelled = new CancellationTokenSource();
        await cancelled.CancelAsync();

        var outcome = await _dispatcher.ExecuteAsync(
            "fs_delete", Args(new { path }), "action-41", Approval("action-41"), cancelled.Token);

        Assert.False(outcome.Ok);
        Assert.Equal("E_CANCELLED", outcome.ErrorCode);
        Assert.True(File.Exists(path));
    }

    [Fact]
    public async Task ACancelledRunNeverStartsTheProgram()
    {
        // An approval that arrives after the caller gave up is not permission to run: the check
        // has to happen before Start(), because afterwards the machine has already changed.
        var marker = Path.Combine(_root, "ran.txt");
        var program = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.System), "cmd.exe");

        using var cancelled = new CancellationTokenSource();
        await cancelled.CancelAsync();

        var outcome = await _dispatcher.ExecuteAsync(
            "run_command",
            Args(new { program, args = new[] { "/c", "echo", "ran", ">", marker }, cwd = _root }),
            "action-42",
            Approval("action-42"),
            cancelled.Token);

        Assert.False(outcome.Ok);
        Assert.Equal("E_CANCELLED", outcome.ErrorCode);
        Assert.False(File.Exists(marker));
    }

    [Fact]
    public async Task ACancelledAppendLeavesTheFileWithoutTheNewBytes()
    {
        // Append wrote into the original file, so a cancel half way left the extra bytes behind
        // and the call still reported that it did not happen. It now appends into a copy and
        // moves that into place, so a cancel leaves the original byte for byte.
        var path = WriteFile("appended.txt", "the original line");

        using var cancelled = new CancellationTokenSource();
        await cancelled.CancelAsync();

        var outcome = await _dispatcher.ExecuteAsync(
            "fs_write",
            Args(new { path, content = "\nthe line that never lands", mode = "append" }),
            "action-43",
            Approval("action-43"),
            cancelled.Token);

        Assert.False(outcome.Ok);
        Assert.Equal("E_CANCELLED", outcome.ErrorCode);
        Assert.Equal("the original line", File.ReadAllText(path));
        Assert.Empty(Directory.EnumerateFiles(_root, "*.tmp", SearchOption.AllDirectories));
    }
}
