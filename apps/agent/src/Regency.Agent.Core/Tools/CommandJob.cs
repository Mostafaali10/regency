using System.ComponentModel;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

namespace Regency.Agent.Core.Tools;

/// <summary>
/// The kernel attaches the process to the job during CreateProcess. Assigning it
/// after Process.Start would let a short-lived parent spawn outside containment.
/// Only the three standard streams are inherited. In particular a descendant
/// cannot keep the job alive by inheriting its handle.
/// </summary>
internal static class CommandJob
{
    private const int KillOnClose = 0x2000;
    private const int ExtendedLimitInformation = 9;
    private const int BasicAccountingInformation = 1;
    private const int UseStdHandles = 0x100;
    private const int ExtendedStartupInfo = 0x80000;
    private const int NoWindow = 0x08000000;
    private const int HandleList = 0x20002;
    private const int JobList = 0x2000D;

    public static async Task<int> RunAsync(ExecRequest request, Func<StreamReader, Task> readOut,
        Func<StreamReader, Task> readErr, CancellationToken token)
    {
        using var job = CreateJobObjectW(0, null);
        if (job.IsInvalid) throw new Win32Exception();
        var limits = new Limits { Flags = KillOnClose };
        Check(SetInformationJobObject(job, ExtendedLimitInformation, ref limits, Marshal.SizeOf<Limits>()));

        using var input = Pipe(PipeDirection.Out);
        using var output = Pipe(PipeDirection.In);
        using var error = Pipe(PipeDirection.In);
        token.ThrowIfCancellationRequested();
        var child = Start(request, job, input, output, error, token);
        using var process = new SafeProcessHandle(child.Process, true);
        using var thread = new SafeWaitHandle(child.Thread, true);
        input.DisposeLocalCopyOfClientHandle();
        input.Dispose();
        output.DisposeLocalCopyOfClientHandle();
        error.DisposeLocalCopyOfClientHandle();
        using var cancel = token.Register(() => TerminateJobObject(job, 1));

        using var stdout = new StreamReader(output, Console.OutputEncoding);
        using var stderr = new StreamReader(error, Console.OutputEncoding);
        var readers = Task.WhenAll(Task.Run(() => readOut(stdout)), Task.Run(() => readErr(stderr)));
        var wait = await Task.Run(() => WaitForSingleObject(process, uint.MaxValue)).ConfigureAwait(false);
        if (wait != 0) throw new Win32Exception();
        Check(GetExitCodeProcess(process, out var exitCode));

        // A program can exit while a child still owns the pipes. Stop the whole
        // job first, then drain output and verify that no child remains.
        Check(TerminateJobObject(job, 1));
        while (true)
        {
            Check(QueryInformationJobObject(job, BasicAccountingInformation, out var state, Marshal.SizeOf<Accounting>(), 0));
            if (state.Active == 0) break;
            await Task.Delay(10).ConfigureAwait(false);
        }
        await readers.ConfigureAwait(false);
        token.ThrowIfCancellationRequested();
        return exitCode;
    }

    private static AnonymousPipeServerStream Pipe(PipeDirection direction) =>
        new(direction, HandleInheritability.Inheritable);

    private static ProcessInfo Start(ExecRequest request, SafeFileHandle job, AnonymousPipeServerStream input,
        AnonymousPipeServerStream output, AnonymousPipeServerStream error, CancellationToken token)
    {
        if (string.IsNullOrWhiteSpace(request.Program) || request.Program.Contains('"') ||
            request.Program.Contains('\0') || request.Args.Any(arg => arg.Contains('\0')))
            throw new ArgumentException("Invalid command.");
        var command = new StringBuilder().Append('"').Append(request.Program).Append('"');
        foreach (var arg in request.Args) AppendArgument(command, arg);

        nuint size = 0;
        InitializeProcThreadAttributeList(0, 2, 0, ref size);
        if (size == 0) throw new Win32Exception();
        var attributes = Marshal.AllocHGlobal(checked((int)size));
        var values = Marshal.AllocHGlobal(4 * IntPtr.Size);
        var initialized = false;
        try
        {
            Check(InitializeProcThreadAttributeList(attributes, 2, 0, ref size));
            initialized = true;
            var startup = new Startup
            {
                Size = Marshal.SizeOf<Startup>(), Attributes = attributes, Flags = UseStdHandles,
                Input = input.ClientSafePipeHandle.DangerousGetHandle(),
                Output = output.ClientSafePipeHandle.DangerousGetHandle(),
                Error = error.ClientSafePipeHandle.DangerousGetHandle(),
            };
            Marshal.WriteIntPtr(values, startup.Input);
            Marshal.WriteIntPtr(values, IntPtr.Size, startup.Output);
            Marshal.WriteIntPtr(values, 2 * IntPtr.Size, startup.Error);
            var jobValue = values + 3 * IntPtr.Size;
            Marshal.WriteIntPtr(jobValue, job.DangerousGetHandle());
            Check(UpdateProcThreadAttribute(attributes, 0, HandleList, values, 3 * IntPtr.Size, 0, 0));
            Check(UpdateProcThreadAttribute(attributes, 0, JobList, jobValue, IntPtr.Size, 0, 0));
            token.ThrowIfCancellationRequested();
            Check(CreateProcessW(null, command, 0, 0, true, ExtendedStartupInfo | NoWindow,
                0, request.WorkingDirectory, ref startup, out var child));
            return child;
        }
        finally
        {
            if (initialized) DeleteProcThreadAttributeList(attributes);
            Marshal.FreeHGlobal(values);
            Marshal.FreeHGlobal(attributes);
        }
    }

    // Windows argv escaping: backslashes are doubled only before a quote,
    // including the closing quote. No command interpreter is inserted.
    private static void AppendArgument(StringBuilder command, string value)
    {
        command.Append(' ');
        if (value.Length > 0 && !value.Any(c => char.IsWhiteSpace(c) || c == '"'))
        {
            command.Append(value);
            return;
        }
        command.Append('"');
        var slashes = 0;
        foreach (var c in value)
        {
            if (c == '\\') { slashes++; continue; }
            command.Append('\\', c == '"' ? 2 * slashes + 1 : slashes).Append(c);
            slashes = 0;
        }
        command.Append('\\', 2 * slashes).Append('"');
    }

    private static void Check(bool ok)
    {
        if (!ok) throw new Win32Exception(Marshal.GetLastWin32Error());
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Startup
    {
        public int Size;
        public nint Reserved, Desktop, Title;
        public int X, Y, Width, Height, Columns, Rows, Fill, Flags;
        public short Show, ReservedSize;
        public nint ReservedData, Input, Output, Error, Attributes;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ProcessInfo
    {
        public nint Process, Thread;
        public uint ProcessId, ThreadId;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Limits
    {
        public long ProcessTime, JobTime;
        public int Flags;
        public nuint Minimum, Maximum;
        public uint Processes;
        public nuint Affinity;
        public uint Priority, Scheduling;
        public ulong Reads, Writes, Other, ReadBytes, WriteBytes, OtherBytes;
        public nuint ProcessMemory, JobMemory, PeakProcess, PeakJob;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Accounting
    {
        public long User, Kernel, PeriodUser, PeriodKernel;
        public uint Faults, Total, Active, Terminated;
    }

    private const string Kernel = "kernel32.dll";
    [DllImport(Kernel, CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern SafeFileHandle CreateJobObjectW(nint security, string? name);
    [DllImport(Kernel, SetLastError = true)]
    private static extern bool SetInformationJobObject(SafeFileHandle job, int kind, ref Limits limits, int size);
    [DllImport(Kernel, SetLastError = true)]
    private static extern bool QueryInformationJobObject(SafeFileHandle job, int kind, out Accounting info, int size, nint returned);
    [DllImport(Kernel, SetLastError = true)]
    private static extern bool TerminateJobObject(SafeFileHandle job, uint exit);
    [DllImport(Kernel, SetLastError = true)]
    private static extern bool InitializeProcThreadAttributeList(nint list, int count, int flags, ref nuint size);
    [DllImport(Kernel, SetLastError = true)]
    private static extern bool UpdateProcThreadAttribute(nint list, int flags, nint kind, nint value, nint size, nint old, nint returned);
    [DllImport(Kernel)]
    private static extern void DeleteProcThreadAttributeList(nint list);
    [DllImport(Kernel, CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CreateProcessW(string? application, StringBuilder command, nint processAttributes,
        nint threadAttributes, bool inherit, int flags, nint environment, string directory, ref Startup startup, out ProcessInfo child);
    [DllImport(Kernel, SetLastError = true)]
    private static extern uint WaitForSingleObject(SafeProcessHandle process, uint timeout);
    [DllImport(Kernel, SetLastError = true)]
    private static extern bool GetExitCodeProcess(SafeProcessHandle process, out int code);
}
