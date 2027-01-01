using Microsoft.Win32;
using Regency.Agent.Journal;
using Regency.Protocol;
using System.IO.Pipes;
using System.Security.Cryptography;
using System.Security.Principal;
using System.ServiceProcess;
using System.Text.Json;

namespace Regency.PrivilegedService;

internal sealed class BrokerHost : ServiceBase
{
    private readonly CancellationTokenSource _stop = new();
    private Task? _listener;
    internal BrokerHost() => ServiceName = BrokerProtocol.Service;

    protected override void OnStart(string[] args)
    {
        using var identity = WindowsIdentity.GetCurrent();
        if (!identity.IsSystem) throw new UnauthorizedAccessException();
        var service = (SecurityIdentifier)new NTAccount("NT SERVICE", ServiceName).Translate(typeof(SecurityIdentifier));
        using var root = Registry.LocalMachine.OpenSubKey(BrokerProtocol.RegistryPath) ?? throw new UnauthorizedAccessException();
        var enrollment = Guid.Parse((string)root.GetValue("Enrollment")!);
        var device = Guid.Parse((string)root.GetValue("Device")!);
        var user = new SecurityIdentifier((string)root.GetValue("User")!);
        var agentPath = root.GetValue("AgentPath") as string;
        using var system = root.OpenSubKey("System") ?? throw new UnauthorizedAccessException();
        var secret = ProtectedData.Unprotect((byte[])system.GetValue("ServiceKey")!, enrollment.ToByteArray(), DataProtectionScope.LocalMachine);
        var acl = BrokerPolicy.PipeAcl(service, user);
        var journal = new ActionJournal(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "Regency", "BrokerJournal"));
        _listener = Listen();
        async Task Listen()
        {
            try
            {
                while (!_stop.IsCancellationRequested)
                {
                    using var pipe = NamedPipeServerStreamAcl.Create(BrokerProtocol.Pipe(enrollment), PipeDirection.InOut,
                        1, PipeTransmissionMode.Byte, PipeOptions.Asynchronous | PipeOptions.FirstPipeInstance,
                        16384, 16384, acl);
                    await pipe.WaitForConnectionAsync(_stop.Token);
                    using var deadline = CancellationTokenSource.CreateLinkedTokenSource(_stop.Token);
                    deadline.CancelAfter(TimeSpan.FromSeconds(10));
                    try { await Serve(pipe, secret, device, enrollment, user, agentPath, journal, deadline.Token); }
                    catch (Exception e) when (e is IOException or UnauthorizedAccessException or CryptographicException
                        or InvalidDataException or JsonException or OperationCanceledException) { pipe.Close(); }
                }
            }
            catch (OperationCanceledException) when (_stop.IsCancellationRequested) { }
            finally { CryptographicOperations.ZeroMemory(secret); }
        }
    }

    internal static Task Serve(NamedPipeServerStream pipe, byte[] secret, Guid device, Guid enrollment,
        SecurityIdentifier user, string? agentPath, ActionJournal journal,
        CancellationToken ct, Func<int, string?>? imageOf = null)
    {
        bool Verify()
        {
            var ok = false;
            pipe.RunAsClient(() =>
            {
                using var peer = WindowsIdentity.GetCurrent(true);
                // The logon SID is deliberately not part of this: it changes on every logon, which
                // would take the broker down on the first reboot. The user SID is stable, and the
                // image check below is what actually names the caller.
                ok = peer?.User == user && !new WindowsPrincipal(peer!).IsInRole(WindowsBuiltInRole.Administrator);
            });
            if (!ok) return false;
            // The pipe is writable by this whole logon session, so the session is not an identity.
            // The caller must be the agent image recorded at enrollment; anything unreadable,
            // unrecorded or different is a refusal.
            var image = (imageOf ?? PeerImage.Resolve)(PeerImage.ClientProcessId(pipe));
            return PeerImage.Allowed(image, agentPath) && PeerImage.SamePublisher(image, agentPath);
        }
        return BrokerProtocol.Serve(pipe, secret, Verify, request =>
        {
            var reply = Dispatch(device, enrollment, journal, pipe, request);
            // A refusal and a capability query are the two things an attacker learns from. Record
            // both, so probing an approved target is visible after the fact, not only its success.
            if (reply.Error is not null || request.Action == "status")
                Record(journal, request, reply.Error ?? "status");
            return reply;
        }, ct);
    }

    private static BrokerReply Dispatch(Guid device, Guid enrollment, ActionJournal journal,
        NamedPipeServerStream pipe, BrokerRequest request)
    {
        if (request.Device != device) return BrokerReply.Deny("E_AUTH_FAILED");
        using var root = Registry.LocalMachine.OpenSubKey(BrokerProtocol.RegistryPath);
        if (root?.GetValue("Enrollment") as string != enrollment.ToString()) return BrokerReply.Deny("E_AUTH_FAILED");
        return Handle(new ApprovedActions(root.GetValue("ApprovedActions") as string[]), request, journal,
            target => InteractiveWorker.Start(pipe, target));
    }

    private const int RefusalsPerMinute = 20;
    private static readonly Lock RefusalLock = new();
    private static long _refusals;
    private static long _refusalWindow = Environment.TickCount64;

    private static void Record(ActionJournal journal, BrokerRequest request, string detail)
    {
        lock (RefusalLock)
        {
            var now = Environment.TickCount64;
            if (now - _refusalWindow >= 60_000) { _refusalWindow = now; _refusals = 0; }
            if (_refusals >= RefusalsPerMinute) return;
            _refusals++;
        }
        var id = $"refused-{Guid.NewGuid():N}";
        var text = $"{request.Action}:{detail}";
        try
        {
            journal.Reserve(id, text.Length <= 96 ? text : text[..96]);
            journal.Fail(id, "refused");
        }
        catch (Exception error) when (error is IOException or InvalidOperationException or UnauthorizedAccessException)
        {
            // A journal that cannot be written must not turn a refusal into an execution.
        }
    }

    internal static BrokerReply Handle(ApprovedActions approved, BrokerRequest request, ActionJournal journal,
        Func<string, int>? startInteractive = null)
    {
        if (request.Action == "status") return BrokerReply.Ok(new { provisioned = true,
            capabilities = approved.Names });
        if (request.Action is "service_query" or "service_control")
            return BrokerPolicy.RunService(approved, request, journal, action => action.Execute());
        if (request.Action is "process_start" or "native_interactive")
            return BrokerPolicy.RunProcess(approved, request, journal, startInteractive);
        if (request.Action is "file_read_text" or "file_write_text")
            return BrokerPolicy.RunFile(approved, request, journal);
        return BrokerReply.Deny("E_SCOPE_DENIED");
    }

    protected override void OnStop()
    {
        _stop.Cancel();
        _listener?.GetAwaiter().GetResult();
    }
}
