using System.Diagnostics;
using System.Text;

namespace Regency.Agent.Core.Tools;

/// <summary>One running program the caller started and can still talk to.</summary>
public sealed record ProcessSessionInfo(
    string SessionId,
    int Pid,
    bool Running,
    int? ExitCode,
    long DroppedStdout,
    long DroppedStderr,
    DateTime StartedUtc);

/// <summary>
/// A window into one stream. <c>Offset</c> is an absolute character index into everything the
/// program has printed since it started, so a caller can read the same stream in pieces without
/// ever seeing a character twice or missing one because the buffer had to drop the front.
/// </summary>
public sealed record ProcessChunk(
    string Text,
    string Stderr,
    long NextOffset,
    long Dropped,
    bool Truncated,
    bool Running,
    int? ExitCode);

/// <summary>
/// The managed process-session store. A session is a program this machine started on behalf of a
/// caller, with its three streams held here rather than on the wire: a program that prints a
/// gigabyte must not become a gigabyte in a result, and a caller that reads slowly must not make
/// this machine hold everything it printed.
///
/// Caps: 8 sessions, 256 KiB kept per stream, 30 minutes idle before a session is forgotten.
/// A forgotten session's process is killed first; nothing here leaks a running program.
/// </summary>
public sealed class ProcessSessions : IDisposable
{
    public const int MaxSessions = 8;
    public const int MaxStreamChars = 256 * 1024;
    public static readonly TimeSpan IdleExpiry = TimeSpan.FromMinutes(30);

    private readonly object _gate = new();
    private readonly Dictionary<string, Session> _sessions = new(StringComparer.Ordinal);
    private readonly Func<string, bool> _allowedDirectory;
    private Timer? _expiry;
    private bool _disposed;

    public ProcessSessions(Func<string, bool> allowedDirectory)
    {
        _allowedDirectory = allowedDirectory ?? throw new ArgumentNullException(nameof(allowedDirectory));
    }

    /// <summary>
    /// Starts one program. The working directory is checked before anything is created, and the
    /// executable is run without a shell unless <paramref name="shell"/> asks for one, because a
    /// caller that did not ask for interpretation must not get it.
    /// </summary>
    public (bool Ok, string? ErrorCode, ProcessSessionInfo? Session) Start(
        string? executable,
        IReadOnlyList<string> arguments,
        string? command,
        string? shell,
        string workingDirectory,
        bool interactive,
        bool showWindow)
    {
        lock (_gate)
        {
            Sweep();

            if (_sessions.Count >= MaxSessions)
            {
                return (false, "E_LIMIT", null);
            }

            if (string.IsNullOrWhiteSpace(workingDirectory) || !_allowedDirectory(workingDirectory))
            {
                return (false, "E_CWD_DENIED", null);
            }

            var start = BuildStartInfo(executable, arguments, command, shell, workingDirectory, interactive, showWindow);
            if (start is null)
            {
                return (false, "E_BAD_ARGS", null);
            }

            var process = new Process { StartInfo = start, EnableRaisingEvents = true };

            try
            {
                if (!process.Start())
                {
                    return (false, "E_SPAWN_FAILED", null);
                }
            }
            catch (Exception error) when (error is System.ComponentModel.Win32Exception or InvalidOperationException or IOException)
            {
                process.Dispose();
                return (false, "E_SPAWN_FAILED", null);
            }

            var session = new Session(process);
            _sessions[session.Id] = session;
            _expiry ??= new Timer(_ => { lock (_gate) Sweep(); }, null, IdleExpiry, TimeSpan.FromMinutes(1));

            session.Pump(process.StandardOutput, session.Stdout, () => session.OutClosed = true);
            session.Pump(process.StandardError, session.Stderr, () => session.ErrClosed = true);

            return (true, null, session.Info());
        }
    }

    /// <summary>
    /// The command line a shell session becomes. PowerShell is the default on Windows; <c>cmd</c>
    /// is honoured when asked for, and nothing else is: an unknown shell is refused rather than
    /// guessed, so a caller never gets a different interpreter than the one it named.
    /// </summary>
    private static ProcessStartInfo? BuildStartInfo(
        string? executable,
        IReadOnlyList<string> arguments,
        string? command,
        string? shell,
        string workingDirectory,
        bool interactive,
        bool showWindow)
    {
        var start = new ProcessStartInfo
        {
            WorkingDirectory = workingDirectory,
            UseShellExecute = false,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            CreateNoWindow = !showWindow,
        };

        if (!string.IsNullOrWhiteSpace(command))
        {
            var kind = string.IsNullOrWhiteSpace(shell) ? "powershell" : shell.Trim().ToLowerInvariant();
            switch (kind)
            {
                case "powershell":
                case "pwsh":
                    start.FileName = "powershell.exe";
                    start.ArgumentList.Add("-NoProfile");
                    start.ArgumentList.Add("-NonInteractive");
                    start.ArgumentList.Add("-Command");
                    start.ArgumentList.Add(command);
                    return start;
                case "cmd":
                    start.FileName = "cmd.exe";
                    start.ArgumentList.Add("/c");
                    start.ArgumentList.Add(command);
                    return start;
                default:
                    return null;
            }
        }

        if (string.IsNullOrWhiteSpace(executable))
        {
            return null;
        }

        start.FileName = executable;
        foreach (var argument in arguments)
        {
            start.ArgumentList.Add(argument);
        }

        if (!interactive)
        {
            start.RedirectStandardInput = true;
        }

        return start;
    }

    public ProcessSessionInfo? Get(string sessionId)
    {
        lock (_gate)
        {
            Sweep();
            return _sessions.TryGetValue(sessionId, out var session) ? session.Info() : null;
        }
    }

    public IReadOnlyList<ProcessSessionInfo> List()
    {
        lock (_gate)
        {
            Sweep();
            return _sessions.Values.Select(session => session.Info()).ToArray();
        }
    }

    public (bool Ok, string? ErrorCode, ProcessChunk? Chunk) Read(string sessionId, long offset)
    {
        var session = Find(sessionId);
        if (session is null)
        {
            return (false, "E_NOT_FOUND", null);
        }

        session.Touch();
        return (true, null, session.Read(offset));
    }

    public string? Write(string sessionId, string input)
    {
        var session = Find(sessionId);
        if (session is null)
        {
            return "E_NOT_FOUND";
        }

        if (!session.Write(input))
        {
            return "E_BAD_ARGS";
        }

        return null;
    }

    public string? CloseStdin(string sessionId)
    {
        var session = Find(sessionId);
        if (session is null)
        {
            return "E_NOT_FOUND";
        }

        session.CloseStdin();
        return null;
    }

    public string? Kill(string sessionId, string? signal)
    {
        var session = Find(sessionId);
        if (session is null)
        {
            return "E_NOT_FOUND";
        }

        return session.Kill(string.Equals(signal, "terminate", StringComparison.OrdinalIgnoreCase)) ? null : "E_KILL_FAILED";
    }

    /// <summary>Forgets a session. A program that is still running is killed first unless forced.</summary>
    public string? Forget(string sessionId, bool force)
    {
        lock (_gate)
        {
            if (!_sessions.TryGetValue(sessionId, out var session))
            {
                return "E_NOT_FOUND";
            }

            if (session.Running && !force)
            {
                return "E_DEVICE_BUSY";
            }

            session.Kill(false);
            session.Dispose();
            _sessions.Remove(sessionId);
            return null;
        }
    }

    private Session? Find(string sessionId)
    {
        lock (_gate)
        {
            Sweep();
            return _sessions.TryGetValue(sessionId, out var session) ? session : null;
        }
    }

    /// <summary>Expires idle sessions when accessed or on the timer when the agent is quiet.</summary>
    private void Sweep()
    {
        var now = DateTime.UtcNow;
        foreach (var (id, session) in _sessions.ToArray())
        {
            if (now - session.LastAccessUtc < IdleExpiry)
            {
                continue;
            }

            session.Kill(false);
            session.Dispose();
            _sessions.Remove(id);
        }
        if (_sessions.Count == 0)
        {
            _expiry?.Dispose();
            _expiry = null;
        }
    }

    public void Dispose()
    {
        if (_disposed)
        {
            return;
        }

        _disposed = true;

        lock (_gate)
        {
            foreach (var session in _sessions.Values)
            {
                session.Kill(false);
                session.Dispose();
            }

            _sessions.Clear();
            _expiry?.Dispose();
        }
    }

    private sealed class Session : IDisposable
    {
        private readonly Process _process;
        private readonly object _streamGate = new();
        private readonly StringBuilder _stdout = new();
        private readonly StringBuilder _stderr = new();
        private long _droppedOut;
        private long _droppedErr;
        private bool _stdinClosed;
        private IntPtr _job;

        public Session(Process process)
        {
            _process = process;
            _job = JobObject.Attach(process);
            Id = Guid.NewGuid().ToString("n")[..12];
            StartedUtc = DateTime.UtcNow;
            LastAccessUtc = StartedUtc;
        }

        public string Id { get; }

        public DateTime StartedUtc { get; }

        public DateTime LastAccessUtc { get; private set; }

        public StringBuilder Stdout => _stdout;

        public StringBuilder Stderr => _stderr;

        public bool OutClosed { get; set; }

        public bool ErrClosed { get; set; }

        public bool Running
        {
            get
            {
                try
                {
                    return !_process.HasExited;
                }
                catch (InvalidOperationException)
                {
                    return false;
                }
            }
        }

        public void Touch() => LastAccessUtc = DateTime.UtcNow;

        public void Pump(StreamReader reader, StringBuilder target, Action onClosed)
        {
            _ = Task.Run(async () =>
            {
                var buffer = new char[8192];

                try
                {
                    while (true)
                    {
                        var read = await reader.ReadAsync(buffer.AsMemory()).ConfigureAwait(false);
                        if (read == 0)
                        {
                            break;
                        }

                        lock (_streamGate)
                        {
                            if (ReferenceEquals(target, _stdout))
                            {
                                Append(target, buffer, read, ref _droppedOut);
                            }
                            else
                            {
                                Append(target, buffer, read, ref _droppedErr);
                            }
                        }
                    }
                }
                catch (Exception error) when (error is IOException or ObjectDisposedException or OperationCanceledException)
                {
                }
                finally
                {
                    onClosed();
                }
            });
        }

        /// <summary>
        /// Appends, then drops from the front until the buffer is back inside its cap. Dropping is
        /// counted, never silent: the count is what lets a reader tell "nothing new" from "you were
        /// too slow and this is gone".
        /// </summary>
        private static void Append(StringBuilder target, char[] buffer, int count, ref long dropped)
        {
            target.Append(buffer, 0, count);

            var excess = target.Length - MaxStreamChars;
            if (excess <= 0)
            {
                return;
            }

            target.Remove(0, excess);
            dropped += excess;
        }

        public ProcessChunk Read(long offset)
        {
            string text;
            long dropped;
            bool running;
            int? exitCode;

            string stderr;
            long next;
            lock (_streamGate)
            {
                dropped = _droppedOut;
                next = dropped + _stdout.Length;
                stderr = _stderr.ToString();
                var start = (int)Math.Clamp(offset - dropped, 0, _stdout.Length);
                text = _stdout.ToString(start, _stdout.Length - start);
            }

            running = Running;
            exitCode = running ? null : SafeExitCode();

            return new ProcessChunk(text, stderr, next, dropped, dropped > offset, running, exitCode);
        }

        private int? SafeExitCode()
        {
            try
            {
                return _process.ExitCode;
            }
            catch (InvalidOperationException)
            {
                return null;
            }
        }

        public bool Write(string input)
        {
            if (_stdinClosed)
            {
                return false;
            }

            // A child that stops reading would otherwise park this thread for as long as it lives.
            // The write gets a deadline, and one that misses it closes stdin for good so the same
            // session cannot be driven into the block twice.
            var write = Task.Run(() =>
            {
                try
                {
                    _process.StandardInput.Write(input);
                    _process.StandardInput.Flush();
                    return true;
                }
                catch (Exception error) when (error is IOException or ObjectDisposedException or InvalidOperationException)
                {
                    return false;
                }
            });
            if (write.Wait(TimeSpan.FromSeconds(10)))
            {
                return write.Result;
            }

            _stdinClosed = true;
            return false;
        }

        public void CloseStdin()
        {
            if (_stdinClosed)
            {
                return;
            }

            _stdinClosed = true;

            try
            {
                _process.StandardInput.Close();
            }
            catch (Exception error) when (error is IOException or ObjectDisposedException or InvalidOperationException)
            {
            }
        }

        public bool Kill(bool gentle)
        {
            try
            {
                if (_process.HasExited)
                {
                    return true;
                }

                _process.Kill(entireProcessTree: true);
                // Killing is a request. The answer is whether it exited, and a process that is
                // still alive must never be reported as killed.
                return _process.WaitForExit(5000);
            }
            catch (Exception error) when (error is InvalidOperationException or System.ComponentModel.Win32Exception or NotSupportedException)
            {
                return false;
            }
        }

        public ProcessSessionInfo Info() => new(
            Id,
            SafePid(),
            Running,
            Running ? null : SafeExitCode(),
            _droppedOut,
            _droppedErr,
            StartedUtc);

        private int SafePid()
        {
            try
            {
                return _process.Id;
            }
            catch (InvalidOperationException)
            {
                return -1;
            }
        }

        public void Dispose()
        {
            // Closing the job handle is what takes the children with it, so it comes first.
            JobObject.Release(_job);
            _job = IntPtr.Zero;
            try
            {
                _process.Dispose();
            }
            catch (InvalidOperationException)
            {
            }
        }
    }
}
