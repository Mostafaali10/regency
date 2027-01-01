using System.Text.Json;

namespace Regency.Agent.Core.Tools;

/// <summary>
/// Phase 2b of the 89-tool plan: a shell command and the managed process sessions behind it.
/// `exec_command` is the one-shot form and rides the existing contained runner; the seven
/// `process_*` tools are the long-lived form and live in <see cref="ProcessSessions"/>.
/// Nothing here prompts a person (D29).
/// </summary>
public sealed partial class ToolDispatcher
{
    private ProcessSessions Sessions => _sessionStore ??= new ProcessSessions(
        directory => _fs.IsAllowed(directory, out _));

    private ProcessSessions? _sessionStore;

    private static string DefaultDirectory() => Environment.CurrentDirectory;

    /// <summary>
    /// The shell a command line becomes, as a program and its arguments. Nothing is guessed: an
    /// unknown shell is refused so a caller never gets an interpreter it did not name.
    /// </summary>
    private static (string Program, List<string> Args)? ShellCommand(string command, string? shell)
    {
        var kind = string.IsNullOrWhiteSpace(shell) ? "powershell" : shell.Trim().ToLowerInvariant();

        return kind switch
        {
            "powershell" or "pwsh" => ("powershell.exe",
                new List<string> { "-NoProfile", "-NonInteractive", "-Command", command }),
            "cmd" => ("cmd.exe", new List<string> { "/c", command }),
            _ => null,
        };
    }

    private async Task<ToolOutcome> ExecCommandAsync(
        JsonElement args,
        string actionId,
        System.Diagnostics.Stopwatch started,
        CancellationToken cancellationToken)
    {
        var command = RequiredString(args, "command");
        if (string.IsNullOrWhiteSpace(command))
        {
            return ToolOutcome.Failed("E_BAD_ARGS", "exec_command needs a command.", started.ElapsedMilliseconds);
        }

        var directory = RequiredString(args, "cwd") ?? DefaultDirectory();
        var shell = OptionalString(args, "shell");
        var timeoutMs = Math.Clamp(OptionalInt(args, "timeout_ms") ?? 30000, 1, 120000);
        var maxBytes = Math.Clamp(OptionalInt(args, "max_bytes") ?? 262144, 1, 1048576);

        if (OptionalBool(args, "background") ?? false)
        {
            var startedSession = Sessions.Start(null, Array.Empty<string>(), command, shell, directory, false, false);
            return startedSession.Ok
                ? new ToolOutcome(true, new { session_id = startedSession.Session!.SessionId, pid = startedSession.Session.Pid, background = true }, null, null, started.ElapsedMilliseconds)
                : ToolOutcome.Failed(startedSession.ErrorCode ?? "E_INTERNAL", Describe(startedSession.ErrorCode), started.ElapsedMilliseconds);
        }

        var built = ShellCommand(command, shell);
        if (built is null)
        {
            return ToolOutcome.Failed("E_BAD_ARGS", "That shell is not one this device runs.", started.ElapsedMilliseconds);
        }

        var request = new ExecRequest(
            actionId,
            actionId,
            built.Value.Program,
            built.Value.Args,
            directory,
            Math.Max(1, timeoutMs / 1000));

        var result = await _exec.RunAsync(request, cancellationToken).ConfigureAwait(false);

        if (!result.Ok)
        {
            return ToolOutcome.Failed(result.ErrorCode ?? "E_INTERNAL", Describe(result.ErrorCode), started.ElapsedMilliseconds);
        }

        var stdout = Truncate(result.Stdout ?? string.Empty, maxBytes);
        var stderr = Truncate(result.Stderr ?? string.Empty, maxBytes);

        return new ToolOutcome(
            true,
            new
            {
                exit_code = result.ExitCode,
                stdout,
                stderr,
                duration_ms = result.DurationMs,
                background = false,
            },
            null,
            null,
            started.ElapsedMilliseconds);
    }

    private static string Truncate(string text, int maxBytes)
    {
        if (System.Text.Encoding.UTF8.GetByteCount(text) <= maxBytes)
        {
            return text;
        }

        var bytes = System.Text.Encoding.UTF8.GetBytes(text);
        var length = maxBytes;

        // Do not split a character: step back off a continuation byte.
        while (length > 0 && (bytes[length] & 0xC0) == 0x80)
        {
            length--;
        }

        return System.Text.Encoding.UTF8.GetString(bytes, 0, length) + "\n[truncated]";
    }

    private ToolOutcome ProcessStart(JsonElement args, System.Diagnostics.Stopwatch started)
    {
        var command = OptionalString(args, "command");
        var executable = OptionalString(args, "executable");

        if (string.IsNullOrWhiteSpace(command) && string.IsNullOrWhiteSpace(executable))
        {
            return ToolOutcome.Failed("E_BAD_ARGS", "process_start needs a command or an executable.", started.ElapsedMilliseconds);
        }

        var arguments = new List<string>();
        if (args.ValueKind == JsonValueKind.Object && args.TryGetProperty("arguments", out var list) &&
            list.ValueKind == JsonValueKind.Array)
        {
            foreach (var item in list.EnumerateArray())
            {
                arguments.Add(item.GetString() ?? string.Empty);
            }
        }

        var started_ = Sessions.Start(
            executable,
            arguments,
            command,
            OptionalString(args, "shell"),
            OptionalString(args, "cwd") ?? DefaultDirectory(),
            OptionalBool(args, "interactive") ?? false,
            OptionalBool(args, "show_window") ?? false);

        if (!started_.Ok)
        {
            return ToolOutcome.Failed(started_.ErrorCode ?? "E_INTERNAL", Describe(started_.ErrorCode), started.ElapsedMilliseconds);
        }

        var session = started_.Session!;

        return new ToolOutcome(
            true,
            new { session_id = session.SessionId, pid = session.Pid, running = session.Running },
            null,
            null,
            started.ElapsedMilliseconds);
    }

    private ToolOutcome ProcessSessionsList(System.Diagnostics.Stopwatch started)
    {
        var sessions = Sessions.List();

        return new ToolOutcome(
            true,
            new
            {
                count = sessions.Count,
                sessions = sessions.Select(session => new
                {
                    session_id = session.SessionId,
                    pid = session.Pid,
                    running = session.Running,
                    exit_code = session.ExitCode,
                    started_utc = session.StartedUtc,
                }),
            },
            null,
            null,
            started.ElapsedMilliseconds);
    }

    private ToolOutcome ProcessRead(JsonElement args, System.Diagnostics.Stopwatch started)
    {
        var sessionId = RequiredString(args, "session_id");
        if (sessionId is null)
        {
            return ToolOutcome.Failed("E_BAD_ARGS", "process_read needs a session_id.", started.ElapsedMilliseconds);
        }

        var offset = OptionalLong(args, "offset") ?? 0;
        var read = Sessions.Read(sessionId, offset);

        if (!read.Ok)
        {
            return ToolOutcome.Failed(read.ErrorCode ?? "E_INTERNAL", Describe(read.ErrorCode), started.ElapsedMilliseconds);
        }

        var chunk = read.Chunk!;

        return new ToolOutcome(
            true,
            new
            {
                session_id = sessionId,
                stdout = chunk.Text,
                next_offset = chunk.NextOffset,
                dropped = chunk.Dropped,
                truncated = chunk.Truncated,
                running = chunk.Running,
                exit_code = chunk.ExitCode,
            },
            null,
            null,
            started.ElapsedMilliseconds);
    }

    private ToolOutcome ProcessWrite(JsonElement args, System.Diagnostics.Stopwatch started)
    {
        var sessionId = RequiredString(args, "session_id");
        var input = RequiredString(args, "input");

        if (sessionId is null || input is null)
        {
            return ToolOutcome.Failed("E_BAD_ARGS", "process_write needs a session_id and input.", started.ElapsedMilliseconds);
        }

        var error = Sessions.Write(sessionId, input);
        return error is null
            ? new ToolOutcome(true, new { written = input.Length }, null, null, started.ElapsedMilliseconds)
            : ToolOutcome.Failed(error, Describe(error), started.ElapsedMilliseconds);
    }

    private ToolOutcome ProcessKill(JsonElement args, System.Diagnostics.Stopwatch started)
    {
        var sessionId = RequiredString(args, "session_id");
        if (sessionId is null)
        {
            return ToolOutcome.Failed("E_BAD_ARGS", "process_kill needs a session_id.", started.ElapsedMilliseconds);
        }

        var error = Sessions.Kill(sessionId, OptionalString(args, "signal"));
        return error is null
            ? new ToolOutcome(true, new { killed = true }, null, null, started.ElapsedMilliseconds)
            : ToolOutcome.Failed(error, Describe(error), started.ElapsedMilliseconds);
    }

    private ToolOutcome ProcessCloseStdin(JsonElement args, System.Diagnostics.Stopwatch started)
    {
        var sessionId = RequiredString(args, "session_id");
        if (sessionId is null)
        {
            return ToolOutcome.Failed("E_BAD_ARGS", "process_close_stdin needs a session_id.", started.ElapsedMilliseconds);
        }

        var error = Sessions.CloseStdin(sessionId);
        return error is null
            ? new ToolOutcome(true, new { stdin_closed = true }, null, null, started.ElapsedMilliseconds)
            : ToolOutcome.Failed(error, Describe(error), started.ElapsedMilliseconds);
    }

    private ToolOutcome ProcessForget(JsonElement args, System.Diagnostics.Stopwatch started)
    {
        var sessionId = RequiredString(args, "session_id");
        if (sessionId is null)
        {
            return ToolOutcome.Failed("E_BAD_ARGS", "process_forget needs a session_id.", started.ElapsedMilliseconds);
        }

        var error = Sessions.Forget(sessionId, OptionalBool(args, "force") ?? false);
        return error is null
            ? new ToolOutcome(true, new { forgotten = true }, null, null, started.ElapsedMilliseconds)
            : ToolOutcome.Failed(error, Describe(error), started.ElapsedMilliseconds);
    }
}
