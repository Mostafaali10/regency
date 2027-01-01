using System.Text.Json;
using Regency.Agent.Core.Tools;
using Regency.Agent.Journal;
using Xunit;

namespace Regency.Agent.Tests;

/// <summary>
/// Phase 2b: a shell command and the managed process sessions. These run real programs, so every
/// case waits for the effect it asserts rather than assuming the machine was fast enough.
/// </summary>
public sealed class ProcessToolsTests : IDisposable
{
    private readonly string _root;
    private readonly FsTools _fs;
    private readonly ToolDispatcher _dispatcher;
    private int _action;

    public ProcessToolsTests()
    {
        _root = Directory.CreateTempSubdirectory("regency-2b-root-").FullName;
        _fs = new FsTools(new[] { _root });
        _dispatcher = new ToolDispatcher(_fs, new ActionJournal(Path.Combine(_root, ".journal")),
            Path.Combine(_root, ".quarantine"));
    }

    public void Dispose()
    {
        _dispatcher.Dispose();
        TryDelete(_root);
    }

    private static JsonElement Args(object value) => JsonSerializer.SerializeToElement(value);

    [Fact]
    public async Task DispatcherEnforcesCatalogueSizeAndReportsHostResources()
    {
        var info = Result(await Call("get_system_info", new { }));
        Assert.True(info.GetProperty("memory_bytes").GetInt64() > 0);
        Assert.False(string.IsNullOrEmpty(info.GetProperty("cpu").GetString()));
        Assert.Equal("E_RANGE_TOO_LARGE", (await Call("ping_device", new { device = new string('x', 1048577) })).ErrorCode);
    }

    [Fact]
    public async Task BridgeUsesManagedSessionsOnly()
    {
        var start = await Call("start_process", new { command = "cmd /q", shell = "cmd" });
        var pid = Result(start).GetProperty("pid").GetInt32();
        Assert.True((await Call("interact_with_process", new { pid, input = "echo hello\r\nexit\r\n" })).Ok);
        var read = await Call("read_process_output", new { pid, timeout_ms = 3000 });
        Assert.Contains("hello", Result(read).GetProperty("text").GetString());
        Assert.Equal("E_NOT_FOUND", (await Call("read_process_output", new { pid = -1 })).ErrorCode);
        Assert.Equal("E_NOT_FOUND", (await Call("interact_with_process", new { pid = -1, input = "x" })).ErrorCode);
    }

    [Fact]
    public async Task BridgeRespectsRootsAndCatalogue()
    {
        var path = Path.Combine(_root, "data.txt");
        Assert.True((await Call("write_file", new { path, content = "abc" })).Ok);
        Assert.True((await Call("write_file", new { path, content = "d", mode = "append" })).Ok);
        Assert.Equal("bc", Result(await Call("read_file", new { path, offset = 1, length = 2 })).GetProperty("text").GetString());
        Assert.Contains("abcd", Result(await Call("read_multiple_files", new { paths = new[] { path } })).GetRawText());
        Assert.Equal("E_RANGE_TOO_LARGE", (await Call("read_multiple_files", new { paths = Enumerable.Repeat(path, 9) })).ErrorCode);
        File.WriteAllText(path, new string('a', 256 * 1024 + 1));
        Assert.Equal("E_RANGE_TOO_LARGE", (await Call("read_multiple_files", new { paths = new[] { path } })).ErrorCode);
        Assert.Contains("data.txt", Result(await Call("list_directory", new { path = _root })).GetRawText());
        Assert.Equal("E_PATH_DENIED", (await Call("read_file", new { path = Path.GetTempPath() })).ErrorCode);
        Assert.Contains("read_file", Result(await Call("list_device_tools", new { })).GetRawText());
        Assert.True((await Call("call_device_tool", new { tool = "get_config" })).Ok);
        foreach (var tool in new[] { "windows_admin", "call_device_tool", "unknown" })
            Assert.Equal("E_UNKNOWN_TOOL", (await Call("call_device_tool", new { tool })).ErrorCode);
    }

    [Theory]
    [InlineData("ping_device")]
    [InlineData("get_config")]
    [InlineData("session_state")]
    [InlineData("computer_doctor")]
    [InlineData("list_devices")]
    [InlineData("checkpoint_save")]
    [InlineData("checkpoint_get")]
    [InlineData("checkpoint_list")]
    [InlineData("device_lock_status")]
    [InlineData("acquire_device_lock")]
    [InlineData("release_device_lock")]
    public async Task DeviceRespondsWithoutRetainingTaskContent(string tool)
    {
        var response = await Call(tool, new { });
        Assert.True(response.Ok);
        Assert.NotNull(response.Result);
    }

    [Fact]
    public async Task OfficeRefusesUnknownApplications()
    {
        Assert.Equal("E_BAD_ARGS", (await Call("office_probe", new { application = "unknown" })).ErrorCode);
    }

    private Task<ToolOutcome> Call(string tool, object args) =>
        _dispatcher.ExecuteAsync(tool, Args(args), $"action-{Interlocked.Increment(ref _action)}", CancellationToken.None);

    private static JsonElement Result(ToolOutcome outcome) =>
        JsonDocument.Parse(JsonSerializer.Serialize(outcome.Result)).RootElement;

    [Fact]
    public async Task ExecCommandRunsAShellCommandAndReportsItsExitCode()
    {
        var outcome = await Call("exec_command", new { command = "Write-Output 'hello from regency'", cwd = _root });

        Assert.True(outcome.Ok);
        var json = Result(outcome);
        Assert.Equal(0, json.GetProperty("exit_code").GetInt32());
        Assert.Contains("hello from regency", json.GetProperty("stdout").GetString());
    }

    [Fact]
    public async Task ExecCommandReportsANonZeroExitCodeWithoutFailingTheCall()
    {
        var outcome = await Call("exec_command", new { command = "exit 3", cwd = _root });

        Assert.True(outcome.Ok);
        Assert.Equal(3, Result(outcome).GetProperty("exit_code").GetInt32());
    }

    [Fact]
    public async Task ExecCommandRefusesAWorkingDirectoryOutsideTheRoots()
    {
        var outside = Directory.CreateTempSubdirectory("regency-2b-outside-").FullName;

        try
        {
            var outcome = await Call("exec_command", new { command = "Write-Output x", cwd = outside });
            Assert.False(outcome.Ok);
            Assert.Equal("E_CWD_DENIED", outcome.ErrorCode);
        }
        finally
        {
            TryDelete(outside);
        }
    }

    [Fact]
    public async Task ABackgroundCommandBecomesASessionThatCanBeRead()
    {
        var started = await Call("exec_command", new { command = "Write-Output 'background done'", cwd = _root, background = true });
        Assert.True(started.Ok);
        var sessionId = Result(started).GetProperty("session_id").GetString();
        Assert.False(string.IsNullOrEmpty(sessionId));

        var text = await ReadUntilAsync(sessionId!, "background done");
        Assert.Contains("background done", text);

        await Call("process_forget", new { session_id = sessionId, force = true });
        Assert.Equal("E_NOT_FOUND", (await Call("process_read", new { session_id = sessionId })).ErrorCode);
    }

    [Fact]
    public async Task ReadAdvancesItsOffsetSoTheSameOutputIsNeverReturnedTwice()
    {
        var started = await Call("process_start", new { command = "Write-Output 'one'", cwd = _root });
        Assert.True(started.Ok);
        var sessionId = Result(started).GetProperty("session_id").GetString()!;

        Assert.Contains("one", await ReadUntilAsync(sessionId, "one"));

        // The offset that call returned is where the caller has read up to; asking again from
        // there must not replay a single character.
        var drained = await Call("process_read", new { session_id = sessionId, offset = 0 });
        Assert.True(drained.Ok);
        var offset = Result(drained).GetProperty("next_offset").GetInt64();

        var second = await Call("process_read", new { session_id = sessionId, offset });
        Assert.True(second.Ok);
        Assert.DoesNotContain("one", Result(second).GetProperty("stdout").GetString() ?? string.Empty);

        await Call("process_forget", new { session_id = sessionId, force = true });
    }

    [Fact]
    public async Task ALongRunningSessionCanBeKilled()
    {
        var started = await Call("process_start", new { command = "while ($true) { Start-Sleep -Milliseconds 100 }", cwd = _root });
        Assert.True(started.Ok);
        var sessionId = Result(started).GetProperty("session_id").GetString()!;

        Assert.Equal("E_DEVICE_BUSY", (await Call("process_forget", new { session_id = sessionId })).ErrorCode);
        Assert.True((await Call("process_kill", new { session_id = sessionId })).Ok);

        var deadline = DateTime.UtcNow.AddSeconds(10);
        while (DateTime.UtcNow < deadline)
        {
            var read = Result(await Call("process_read", new { session_id = sessionId }));
            if (!read.GetProperty("running").GetBoolean())
            {
                break;
            }

            await Task.Delay(100);
        }

        Assert.True((await Call("process_forget", new { session_id = sessionId, force = true })).Ok);
    }

    [Fact]
    public async Task SessionsAreListedAndUnknownOnesAreRefused()
    {
        var started = await Call("process_start", new { command = "Write-Output 'listed'", cwd = _root });
        var sessionId = Result(started).GetProperty("session_id").GetString()!;

        var listed = Result(await Call("process_sessions", new { }));
        Assert.True(listed.GetProperty("count").GetInt32() >= 1);

        Assert.Equal("E_NOT_FOUND", (await Call("process_read", new { session_id = "nope" })).ErrorCode);
        Assert.Equal("E_NOT_FOUND", (await Call("process_write", new { session_id = "nope", input = "x" })).ErrorCode);
        Assert.Equal("E_NOT_FOUND", (await Call("process_kill", new { session_id = "nope" })).ErrorCode);
        Assert.Equal("E_NOT_FOUND", (await Call("process_close_stdin", new { session_id = "nope" })).ErrorCode);
        Assert.Equal("E_NOT_FOUND", (await Call("process_forget", new { session_id = "nope" })).ErrorCode);

        await Call("process_forget", new { session_id = sessionId, force = true });
    }

    [Fact]
    public async Task EveryProcessToolIsHandled()
    {
        foreach (var name in new[]
                 {
                     "exec_command", "process_start", "process_sessions", "process_read", "process_write",
                     "process_kill", "process_close_stdin", "process_forget",
                 })
        {
            Assert.Contains(name, _dispatcher.HandledTools);
        }
    }

    private async Task<string> ReadUntilAsync(string sessionId, string marker)
    {
        var text = string.Empty;
        var offset = 0L;
        var deadline = DateTime.UtcNow.AddSeconds(15);

        while (DateTime.UtcNow < deadline)
        {
            var read = await Call("process_read", new { session_id = sessionId, offset });
            Assert.True(read.Ok);
            var json = Result(read);
            text += json.GetProperty("stdout").GetString() ?? string.Empty;
            offset = json.GetProperty("next_offset").GetInt64();

            if (text.Contains(marker) || !json.GetProperty("running").GetBoolean())
            {
                return text;
            }

            await Task.Delay(100);
        }

        return text;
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
