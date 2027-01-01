using System.Text.Json;
using Regency.Protocol;

namespace Regency.Agent.Core.Tools;

/// <summary>What one tool call produced, in the shape the protocol's ResponsePayload expects.</summary>
public sealed record ToolOutcome(bool Ok, object? Result, string? ErrorCode, string? ErrorMessage, long ElapsedMs)
{
    public static ToolOutcome Failed(string code, string message, long elapsedMs) =>
        new(false, null, code, message, elapsedMs);
}

/// <summary>
/// Runs one tool call on this machine.
///
/// The catalogue lives in packages/mcp-tools (TypeScript) and is the authority on which tools
/// exist, their scopes and their caps. This class is the device's half: it refuses anything it
/// does not implement rather than guessing, and it re-checks the caps itself, because the server
/// is not the only thing that can send a request down a socket.
///
/// All mutations are journaled. Nothing asks a person before a tool runs (D29): the scope on the
/// credential and the device grant decided the call before it arrived, and the journal is what
/// stops the same action id running twice.
/// </summary>
public sealed partial class ToolDispatcher : IDisposable
{
    public void Dispose() { Sessions.Dispose(); _browser.Dispose(); }
    private delegate Task<ToolOutcome> ToolHandler(JsonElement args, string actionId,
        System.Diagnostics.Stopwatch started, CancellationToken token);
    private readonly Dictionary<string, ToolHandler> _handlers;
    internal IEnumerable<string> HandledTools => _handlers.Keys;

    private readonly FsTools _fs;
    private readonly Regency.Agent.Journal.ActionJournal? _journal;
    private readonly ExecTools _exec;
    private readonly SearchTools _search;
    private readonly string _quarantineDirectory;
    private readonly string? _agentVersion;

    public ToolDispatcher(
        FsTools fs,
        Regency.Agent.Journal.ActionJournal? journal = null,
        string? quarantineDirectory = null,
        string? agentVersion = null,
        Guid deviceId = default)
    {
        _fs = fs ?? throw new ArgumentNullException(nameof(fs));
        _desktop = new Regency.Agent.Native.Desktop { AllowedPath = path => _fs.IsAllowed(path, out _) };
        _journal = journal;
        _exec = new ExecTools(_fs);
        Sessions = new ProcessSessions(directory => _fs.IsAllowed(directory, out _));
        _search = new SearchTools(_fs);
        _agentVersion = agentVersion;
        _quarantineDirectory = quarantineDirectory
            ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Regency", "quarantine");
        _handlers = new(StringComparer.Ordinal)
        {
            ["fs_read"] = (a, _, timer, ct) => ReadAsync(a, timer, ct),
            ["fs_list"] = (a, _, timer, _) => Task.FromResult(List(a, timer)),
            ["search_files"] = (a, _, timer, ct) => Task.FromResult(Search(a, timer, ct)),
            ["get_system_info"] = (_, _, timer, _) => Task.FromResult(SystemInfo(timer)),
            ["fs_write"] = (a, _, timer, ct) => WriteAsync(a, timer, ct),
            ["fs_delete"] = (a, _, timer, ct) => Task.FromResult(Delete(a, timer, ct)),
            ["fs_move"] = (a, _, timer, ct) => Task.FromResult(Move(a, timer, ct)),
            ["run_command"] = RunCommandAsync,
            ["fs_stat"] = (a, actionId, timer, ct) => Task.FromResult(FsStat(a, timer)),
            ["fs_read_text"] = FsReadTextAsync,
            ["fs_read_binary"] = FsReadBinaryAsync,
            ["fs_write_text"] = FsWriteTextAsync,
            ["fs_write_binary"] = FsWriteBinaryAsync,
            ["fs_mkdir"] = (a, actionId, timer, ct) => Task.FromResult(FsMkdir(a, timer)),
            ["fs_copy"] = (a, actionId, timer, ct) => Task.FromResult(FsCopy(a, timer, ct)),
            ["fs_remove"] = (a, actionId, timer, ct) => Task.FromResult(FsRemove(a, timer, ct)),
            ["fs_search"] = (a, actionId, timer, ct) => Task.FromResult(FsSearch(a, timer, ct)),
            ["exec_command"] = ExecCommandAsync,
            ["process_start"] = (a, actionId, timer, ct) => Task.FromResult(ProcessStart(a, timer)),
            ["process_sessions"] = (a, actionId, timer, ct) => Task.FromResult(ProcessSessionsList(timer)),
            ["process_read"] = (a, actionId, timer, ct) => Task.FromResult(ProcessRead(a, timer)),
            ["process_write"] = (a, actionId, timer, ct) => Task.FromResult(ProcessWrite(a, timer)),
            ["process_kill"] = (a, actionId, timer, ct) => Task.FromResult(ProcessKill(a, timer)),
            ["process_close_stdin"] = (a, actionId, timer, ct) => Task.FromResult(ProcessCloseStdin(a, timer)),
            ["process_forget"] = (a, actionId, timer, ct) => Task.FromResult(ProcessForget(a, timer)),
            ["ping_device"] = (_, _, t, _) => Done(new { pong = true }, t),
            ["session_state"] = (_, _, t, _) => Done(SessionState(), t),
            ["computer_doctor"] = (_, _, t, _) => Done(new { session = SessionState(), os = Environment.OSVersion.VersionString,
                background = true, native_helper = true, cdp = _browser.Running }, t),
            ["office_probe"] = (a, _, t, _) => Task.FromResult(Office.OfficeProbe.Run(OptionalString(a, "application") ?? "all", t)),
            ["list_device_tools"] = (_, _, t, _) => Done(new { tools = HandledTools.Where(BridgeTarget).Order().ToArray() }, t),
            ["call_device_tool"] = CallDeviceTool,
            ["get_config"] = (_, _, t, _) => Done(new { allowed_directories = _fs.Roots, max_read_bytes = FsTools.MaxReadBytes }, t),
            ["start_process"] = BridgeStart,
            ["interact_with_process"] = (a, _, t, ct) => BridgeOutput(a, true, t, ct),
            ["read_process_output"] = (a, _, t, ct) => BridgeOutput(a, false, t, ct),
            ["read_file"] = BridgeRead,
            ["read_multiple_files"] = BridgeReadMany,
            ["list_directory"] = (a, _, t, _) => Task.FromResult(List(a, t, 10)),
            ["write_file"] = BridgeWrite,
        };
        foreach (var name in AccountTools)
            _handlers[name] = (_, _, t, _) => Done(new { acknowledged = true }, t);
        var broker = new Privileged.BrokerClient(deviceId);
        _handlers["windows_admin"] = (args, id, timer, ct) => Admin(args, id, timer, ct, broker.Request);
        _handlers["windows_admin_status"] = async (_, id, t, ct) =>
        {
            var status = await broker.Request("status", id, JsonSerializer.SerializeToElement(new { }), ct);
            if (status.Error == "E_NOT_IMPLEMENTED") return await Done(new { provisioned = false, capabilities = Array.Empty<string>() }, t);
            return status.Error == null ? await Done(status.Result, t)
                : ToolOutcome.Failed(status.Error, "Broker unavailable.", t.ElapsedMilliseconds);
        };
        foreach (var name in new[] { "browser_status", "browser_start", "browser_tabs", "browser_navigate", "browser_eval", "browser_text", "browser_click", "browser_type", "browser_wait_selector", "browser_batch", "browser_screenshot", "computer_operation_status", "computer_observe", "computer_act", "computer_semantic_act", "computer_execute", "computer_browser_observe", "computer_browser_act", "computer_plan", "computer_background_task", "computer_cancel", "computer_release_inputs", "computer" })
            _handlers[name] = (a, id, t, ct) => PhaseThree(name, a, id, t, ct);
        foreach (var name in new[] { "observe_desktop", "semantic_snapshot", "screenshot", "list_windows", "foreground_window", "ui_tree", "ui_find", "clipboard_get", "wait_window" })
            _handlers[name] = (a, _, t, ct) => DesktopCall(name, a, t, ct);
        foreach (var name in new[] { "native_call", "native_batch", "desktop_batch", "click_preview", "semantic_batch", "focus_window", "ui_invoke", "ui_set_value", "mouse", "scroll", "hotkey", "type_text", "clipboard_set", "launch_app", "ui_click", "ui_type" })
            _handlers[name] = (a, _, t, ct) => DesktopCall(name, a, t, ct);
    }

    /// <summary>Tools that change the machine, and therefore have to be journaled before they run.</summary>
    private static bool ChangesTheMachine(string tool) => ToolCatalogue.All[tool].Journaled;

    public async Task<ToolOutcome> ExecuteAsync(
        string tool,
        JsonElement args,
        string actionId,
        CancellationToken cancellationToken)
    {
        var started = System.Diagnostics.Stopwatch.StartNew();

        if (!_handlers.TryGetValue(tool, out var handler) || !ToolCatalogue.All[tool].Implemented)
            return ToolOutcome.Failed("E_UNKNOWN_TOOL", $"There is no tool named '{tool}'.", started.ElapsedMilliseconds);

        if (args.ValueKind != JsonValueKind.Object)
            return ToolOutcome.Failed("E_BAD_ARGS", "Expected an object.", started.ElapsedMilliseconds);
        if (System.Text.Encoding.UTF8.GetByteCount(args.GetRawText()) > ToolCatalogue.All[tool].MaxPayloadBytes)
            return ToolOutcome.Failed("E_RANGE_TOO_LARGE", Describe("E_RANGE_TOO_LARGE"), started.ElapsedMilliseconds);

        // Reserve first, and let a refusal stop the call. The reservation is the proof that this
        // action id had not already run, and it reaches the disk before anything is touched: a
        // process that dies mid-action leaves an Unknown entry, never a silent replay.
        var reserved = false;

        if (ChangesTheMachine(tool))
        {
            if (_journal is null)
            {
                return ToolOutcome.Failed("E_NO_JOURNAL", "This agent has no action journal; refusing to change the machine.", 0);
            }

            try
            {
                // The fingerprint records which tool with which arguments used this id, so an
                // entry can answer "was this the same call?", not only "did the id exist?".
                _journal.Reserve(actionId, $"{tool} {Fingerprint(args)}");
                reserved = true;
            }
            catch (InvalidOperationException error)
            {
                return ToolOutcome.Failed("E_ACTION_REPLAYED", error.Message, started.ElapsedMilliseconds);
            }
        }

        try
        {
            if (reserved && cancellationToken.IsCancellationRequested)
            {
                // A caller that gave up before the work started is told the call was cancelled.
                // Nothing has changed on the machine at this point.
                return ToolOutcome.Failed("E_CANCELLED", "The call was cancelled before it ran.", started.ElapsedMilliseconds);
            }

            var outcome = await handler(args, actionId, started, cancellationToken).ConfigureAwait(false);
            if (reserved && outcome.Ok) _journal!.Commit(actionId, "completed");
            // Only an outcome nobody can know is Unknown. A clean refusal changed nothing, and
            // marking it Unknown spends the action id on a call that never ran.
            else if (reserved && outcome.ErrorCode is "E_TIMEOUT" or "E_INTERNAL" or "E_AUTH_FAILED")
                _journal!.MarkUnknown(actionId);
            return outcome;
        }
        catch (OperationCanceledException)
        {
            if (reserved)
            {
                _journal?.MarkUnknown(actionId);
            }

            throw;
        }
        catch (Exception error)
        {
            // The message stays here. A .NET exception message carries full local paths, and the
            // protocol is not the place to send a person's directory layout to the server.
            System.Diagnostics.Debug.WriteLine($"{tool} failed: {error.GetType().Name}");
            if (reserved)
            {
                _journal?.MarkUnknown(actionId);
            }

            return ToolOutcome.Failed("E_INTERNAL", "The tool failed on this machine.", started.ElapsedMilliseconds);
        }
        finally
        {
            // A call that got past dispatch without a side effect still closes its reservation,
            // so the journal never keeps an entry open for a call that has ended.
            if (reserved && _journal?.Query(actionId)?.State == Regency.Agent.Journal.JournalState.InProgress)
            {
                _journal.Fail(actionId, "finished without a side effect");
            }
        }
    }

    /// <summary>A stable digest of the arguments, so an entry says which call it was.</summary>
    private static string Fingerprint(JsonElement args)
    {
        var raw = args.ValueKind == JsonValueKind.Undefined ? "{}" : args.GetRawText();
        var hash = System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(raw));
        return Convert.ToHexString(hash)[..16].ToLowerInvariant();
    }

    private async Task<ToolOutcome> WriteAsync(
        JsonElement args,
        System.Diagnostics.Stopwatch started,
        CancellationToken cancellationToken)
    {
        var path = RequiredString(args, "path");
        var content = RequiredString(args, "content");

        if (path is null || content is null)
        {
            return ToolOutcome.Failed("E_BAD_ARGS", "fs_write needs a path and content.", started.ElapsedMilliseconds);
        }

        var mode = OptionalString(args, "mode") ?? "create";
        var createDirectories = OptionalBool(args, "create_dirs") ?? false;

        var written = await _fs
            .WriteAsync(path, content, mode, createDirectories, cancellationToken)
            .ConfigureAwait(false);

        if (!written.Ok)
        {
            return ToolOutcome.Failed(written.ErrorCode ?? "E_INTERNAL", Describe(written.ErrorCode), started.ElapsedMilliseconds);
        }

        return new ToolOutcome(
            true,
            new { path = written.Path, bytes = written.BytesWritten, mode },
            null,
            null,
            started.ElapsedMilliseconds);
    }

    private ToolOutcome Move(JsonElement args, System.Diagnostics.Stopwatch started, CancellationToken token)
    {
        var path = RequiredString(args, "path");
        var destination = RequiredString(args, "destination");
        if (string.IsNullOrWhiteSpace(path) || string.IsNullOrWhiteSpace(destination))
            return ToolOutcome.Failed("E_BAD_ARGS", "fs_move needs a path and destination.", started.ElapsedMilliseconds);
        if (System.Text.Encoding.UTF8.GetByteCount(args.GetRawText()) > ToolCatalogue.All["fs_move"].MaxPayloadBytes)
            return ToolOutcome.Failed("E_TOO_LARGE", "The move arguments exceed the limit.", started.ElapsedMilliseconds);

        var error = _fs.Move(path, destination, OptionalBool(args, "create_parents") ?? false, token);
        return error is null
            ? new ToolOutcome(true, new { moved = true }, null, null, started.ElapsedMilliseconds)
            : ToolOutcome.Failed(error, Describe(error), started.ElapsedMilliseconds);
    }

    private ToolOutcome Delete(JsonElement args, System.Diagnostics.Stopwatch started, CancellationToken cancellationToken)
    {
        var path = RequiredString(args, "path");

        if (path is null)
        {
            return ToolOutcome.Failed("E_BAD_ARGS", "fs_delete needs a path.", started.ElapsedMilliseconds);
        }

        var recursive = OptionalBool(args, "recursive") ?? false;
        var deleted = _fs.Delete(path, recursive, _quarantineDirectory, cancellationToken);

        if (!deleted.Ok)
        {
            return ToolOutcome.Failed(deleted.ErrorCode ?? "E_INTERNAL", Describe(deleted.ErrorCode), started.ElapsedMilliseconds);
        }

        // The quarantine path is on this machine; reporting where it went is useful to the person
        // and is not the same as reporting a directory layout the caller never asked for.
        return new ToolOutcome(true, new { quarantined = true }, null, null, started.ElapsedMilliseconds);
    }

    private async Task<ToolOutcome> RunCommandAsync(
        JsonElement args,
        string actionId,
        System.Diagnostics.Stopwatch started,
        CancellationToken cancellationToken)
    {
        var program = RequiredString(args, "program");
        var cwd = RequiredString(args, "cwd");

        if (program is null || cwd is null)
        {
            return ToolOutcome.Failed("E_BAD_ARGS", "run_command needs a program and a cwd.", started.ElapsedMilliseconds);
        }

        var arguments = new List<string>();
        if (args.ValueKind == JsonValueKind.Object
            && args.TryGetProperty("args", out var list)
            && list.ValueKind == JsonValueKind.Array)
        {
            foreach (var item in list.EnumerateArray())
            {
                arguments.Add(item.GetString() ?? string.Empty);
            }
        }

        var request = new ExecRequest(
            actionId,
            actionId,
            program,
            arguments,
            cwd,
            Math.Clamp(OptionalInt(args, "timeout_s") ?? 30, 1, 120));

        var result = await _exec.RunAsync(request, cancellationToken).ConfigureAwait(false);

        if (!result.Ok)
        {
            return ToolOutcome.Failed(result.ErrorCode ?? "E_INTERNAL", Describe(result.ErrorCode), started.ElapsedMilliseconds);
        }

        return new ToolOutcome(
            true,
            new
            {
                exit_code = result.ExitCode,
                stdout = result.Stdout,
                stderr = result.Stderr,
                duration_ms = result.DurationMs,
            },
            null,
            null,
            started.ElapsedMilliseconds);
    }

    private async Task<ToolOutcome> ReadAsync(JsonElement args, System.Diagnostics.Stopwatch started, CancellationToken cancellationToken)
    {
        var path = RequiredString(args, "path");
        if (path is null)
        {
            return ToolOutcome.Failed("E_BAD_ARGS", "fs_read needs a path.", started.ElapsedMilliseconds);
        }

        var encoding = OptionalString(args, "encoding") ?? "utf8";
        // The cap is the device's, whatever the caller asked for.
        var maxBytes = Math.Clamp(OptionalInt(args, "max_bytes") ?? FsTools.MaxReadBytes, 1, FsTools.MaxReadBytes);

        // No offset means the whole file; an offset means a window into it, which is the only way a
        // file larger than one call can carry is readable.
        var offset = OptionalLong(args, "offset");

        var read = await _fs.ReadBytesAsync(path, maxBytes, offset, cancellationToken).ConfigureAwait(false);

        if (!read.Ok || read.Bytes is null)
        {
            return ToolOutcome.Failed(read.ErrorCode ?? "E_INTERNAL", Describe(read.ErrorCode), started.ElapsedMilliseconds);
        }

        var sha256 = read.Sha256 ?? string.Empty;
        var from = offset ?? 0;

        if (encoding == "base64")
        {
            // The bytes, not a re-encoding of a decoded string: a PNG read as text is not a PNG.
            return new ToolOutcome(
                true,
                new { path = read.Path, offset = from, bytes = read.Bytes.Length, total_bytes = read.TotalBytes, sha256, base64 = Convert.ToBase64String(read.Bytes) },
                null,
                null,
                started.ElapsedMilliseconds);
        }

        string text;
        try
        {
            text = new System.Text.UTF8Encoding(encoderShouldEmitUTF8Identifier: false, throwOnInvalidBytes: true)
                .GetString(read.Bytes);
        }
        catch (System.Text.DecoderFallbackException)
        {
            return ToolOutcome.Failed("E_NOT_TEXT", Describe("E_NOT_TEXT"), started.ElapsedMilliseconds);
        }

        return new ToolOutcome(
            true,
            new { path = read.Path, offset = from, bytes = read.Bytes.Length, total_bytes = read.TotalBytes, sha256, text },
            null,
            null,
            started.ElapsedMilliseconds);
    }

    private ToolOutcome List(JsonElement args, System.Diagnostics.Stopwatch started, int maxDepth = 3)
    {
        var path = RequiredString(args, "path");
        if (path is null)
        {
            return ToolOutcome.Failed("E_BAD_ARGS", "fs_list needs a path.", started.ElapsedMilliseconds);
        }

        var limit = Math.Clamp(OptionalInt(args, "limit") ?? 200, 1, 500);

        // fs_list allows three levels and list_directory allows ten.
        var depth = Math.Clamp(OptionalInt(args, "depth") ?? 1, 1, maxDepth);

        if (!_fs.IsAllowed(path, out var resolved))
        {
            return ToolOutcome.Failed("E_PATH_DENIED", "That path is outside the allowed roots.", started.ElapsedMilliseconds);
        }

        if (!Directory.Exists(resolved))
        {
            return ToolOutcome.Failed("E_NOT_DIR", "That path is not a directory.", started.ElapsedMilliseconds);
        }

        // Prove the directory itself through a handle before its names are read. A path that
        // resolved inside the roots a moment ago can be a junction to somewhere else by now.
        using var rootPins = _fs.PinDirectory(resolved);
        if (rootPins is null)
        {
            return ToolOutcome.Failed("E_PATH_DENIED", "That path is outside the allowed roots.", started.ElapsedMilliseconds);
        }

        var entries = new List<object>();
        var truncated = false;

        // Breadth first, so a truncated listing still shows the folder's own contents rather than
        // one deep branch of them.
        var pending = new Queue<(string Path, int Level)>();
        pending.Enqueue((resolved, 1));

        while (pending.Count > 0 && !truncated)
        {
            var (directory, level) = pending.Dequeue();

            // Every directory the walk descends into is proven the same way, not only the first.
            using var pins = _fs.PinDirectory(directory);
            if (pins is null)
            {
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

            foreach (var entry in children)
            {
                if (entries.Count >= limit)
                {
                    truncated = true;
                    break;
                }

                var isDirectory = entry is DirectoryInfo;

                entries.Add(new
                {
                    name = entry.Name,
                    path = entry.FullName,
                    dir = isDirectory,
                    depth = level,
                    bytes = entry is FileInfo file ? file.Length : 0,
                    modified = entry.LastWriteTimeUtc.ToString("O", System.Globalization.CultureInfo.InvariantCulture),
                });

                if (isDirectory && level < depth)
                {
                    // A link is not followed: it can point anywhere, and the roots check cannot
                    // see a path the walk never names.
                    if ((entry.Attributes & FileAttributes.ReparsePoint) == 0)
                    {
                        pending.Enqueue((entry.FullName, level + 1));
                    }
                }
            }
        }

        return new ToolOutcome(true, new { path = resolved, depth, entries, truncated }, null, null, started.ElapsedMilliseconds);
    }

    /// <summary>
    /// What the catalogue promises: OS, agent version, runtime version, free disk and uptime.
    /// Every field is read here, on the machine, and none of it is a path.
    /// </summary>
    private ToolOutcome SystemInfo(System.Diagnostics.Stopwatch started)
    {
        long? freeDisk = null;
        long? totalDisk = null;

        try
        {
            var systemDrive = Path.GetPathRoot(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile));
            if (!string.IsNullOrEmpty(systemDrive))
            {
                var drive = new DriveInfo(systemDrive);
                if (drive.IsReady)
                {
                    freeDisk = drive.AvailableFreeSpace;
                    totalDisk = drive.TotalSize;
                }
            }
        }
        catch (IOException)
        {
            // A drive that will not report is reported as unknown, not as zero.
        }
        catch (UnauthorizedAccessException)
        {
        }

        var result = new
        {
            host = Environment.MachineName,
            os = Environment.OSVersion.VersionString,
            os_version = Environment.OSVersion.Version.ToString(),
            arch = System.Runtime.InteropServices.RuntimeInformation.OSArchitecture.ToString(),
            runtime = Environment.Version.ToString(),
            agent_version = _agentVersion,
            processors = Environment.ProcessorCount,
            cpu = Environment.GetEnvironmentVariable("PROCESSOR_IDENTIFIER") ?? System.Runtime.InteropServices.RuntimeInformation.ProcessArchitecture.ToString(),
            memory_bytes = new Microsoft.VisualBasic.Devices.ComputerInfo().TotalPhysicalMemory,
            uptime_seconds = Environment.TickCount64 / 1000,
            free_disk_bytes = freeDisk,
            total_disk_bytes = totalDisk,
            agent_running = true,
        };

        return new ToolOutcome(true, result, null, null, started.ElapsedMilliseconds);
    }

    /// <summary>
    /// A search is read-only; it is capped instead. The caps live in
    /// SearchTools, and the caller's numbers are clamped here before they reach it.
    /// </summary>
    private ToolOutcome Search(
        JsonElement args,
        System.Diagnostics.Stopwatch started,
        CancellationToken cancellationToken)
    {
        var root = RequiredString(args, "root");
        var pattern = RequiredString(args, "pattern");

        if (root is null || pattern is null)
        {
            return ToolOutcome.Failed("E_BAD_ARGS", "search_files needs a root and a pattern.", started.ElapsedMilliseconds);
        }

        var mode = OptionalString(args, "mode") ?? "name";
        var maxResults = Math.Clamp(OptionalInt(args, "max_results") ?? 50, 1, 100);

        var result = _search.Search(root, pattern, mode, maxResults, cancellationToken);

        if (!result.Ok)
        {
            return ToolOutcome.Failed(result.ErrorCode ?? "E_INTERNAL", Describe(result.ErrorCode), result.ElapsedMs);
        }

        return new ToolOutcome(
            true,
            new
            {
                root,
                pattern,
                mode,
                results = result.Hits.Select(hit => new
                {
                    path = hit.Path,
                    name = hit.Name,
                    bytes = hit.Bytes,
                    line = hit.Line,
                    excerpt = hit.Excerpt,
                }),
                truncated = result.Truncated,
                elapsed_ms = result.ElapsedMs,
            },
            null,
            null,
            started.ElapsedMilliseconds);
    }

    private static string Describe(string? code) => code switch
    {
        "E_NOT_FOUND" => "That file does not exist.",
        "E_PATH_DENIED" => "That path is outside the allowed roots.",
        "E_RANGE_TOO_LARGE" => "That file is larger than the limit; ask for a narrower range.",
        "E_NOT_TEXT" => "That file is not UTF-8 text; ask for base64.",
        "E_FILE_CHANGED" => "The file changed while it was being read.",
        "E_FILE_UNREADABLE" => "The file could not be opened.",
        "E_TIMEOUT" => "The program ran past its timeout and was stopped.",
        "E_SPAWN_FAILED" => "The program could not be started.",
        "E_CWD_DENIED" => "The working directory is outside the allowed roots.",
        "E_EXISTS" => "That file already exists.",
        "E_TOO_LARGE" => "The content is larger than one write may carry.",
        "E_DISK_FULL" => "The write failed; the disk may be full.",
        "E_NOT_EMPTY" => "That folder is not empty; a recursive delete is required.",
        "E_BAD_PATTERN" => "That pattern is not a valid expression.",
        "E_NOT_DIR" => "That path is not a folder.",
        "E_LIMIT" => "There is more here than one call returns; narrow the request.",
        "E_CANCELLED" => "The call was cancelled before it finished, so nothing was changed.",
        _ => "The call failed.",
    };

    internal static async Task<ToolOutcome> Admin(JsonElement args, string id, System.Diagnostics.Stopwatch timer,
        CancellationToken ct, Func<string, string, JsonElement, CancellationToken, Task<BrokerReply>> request)
    {
        ToolOutcome Fail(string code) => ToolOutcome.Failed(code, "The privileged operation did not return a successful result.", timer.ElapsedMilliseconds);
        var action = RequiredString(args, "action");
        var empty = JsonSerializer.SerializeToElement(new { });
        var input = args.TryGetProperty("arguments", out var value) ? value : empty;
        if (!BrokerProtocol.IsAction(action) || input.ValueKind != JsonValueKind.Object)
            return Fail("E_BAD_ARGS");
        var reply = await request("status", id, empty, ct);
        if (reply.Error == null)
        {
            if (!reply.Result.GetProperty("capabilities").EnumerateArray().Any(item => item.GetString() == action))
                return Fail("E_SCOPE_DENIED");
            ct.ThrowIfCancellationRequested();
            reply = await request(action!, id, input, ct);
        }
        return reply.Error == null ? await Done(reply.Result, timer) : Fail(reply.Error switch
        {
            "E_INVALID_ARGUMENT" => "E_BAD_ARGS",
            "E_RANGE_TOO_LARGE" => "E_RANGE_TOO_LARGE",
            "E_REPLAY" => "E_ACTION_REPLAYED",
            "E_PROCESS_FAILED" => "E_SPAWN_FAILED",
            "E_SCOPE_DENIED" or "E_AUTH_FAILED" or "E_TIMEOUT" or "E_NOT_IMPLEMENTED" or "E_PATH_DENIED"
                or "E_NOT_TEXT" or "E_NOT_FOUND" or "E_TOO_LARGE" or "E_FILE_UNREADABLE" => reply.Error,
            _ => "E_INTERNAL"
        });
    }

    private static string? RequiredString(JsonElement args, string name) =>
        args.ValueKind == JsonValueKind.Object && args.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String
            ? value.GetString()
            : null;

    private static string? OptionalString(JsonElement args, string name) => RequiredString(args, name);

    private static bool? OptionalBool(JsonElement args, string name)
    {
        if (args.ValueKind != JsonValueKind.Object || !args.TryGetProperty(name, out var value))
        {
            return null;
        }

        return value.ValueKind switch
        {
            JsonValueKind.True => true,
            JsonValueKind.False => false,
            _ => null,
        };
    }

    private static long? OptionalLong(JsonElement args, string name) =>
        args.ValueKind == JsonValueKind.Object
        && args.TryGetProperty(name, out var value)
        && value.ValueKind == JsonValueKind.Number
        && value.TryGetInt64(out var number)
            ? number
            : null;

    private static int? OptionalInt(JsonElement args, string name)
    {
        if (args.ValueKind != JsonValueKind.Object || !args.TryGetProperty(name, out var value))
        {
            return null;
        }

        return value.ValueKind == JsonValueKind.Number && value.TryGetInt32(out var number) ? number : null;
    }
}
