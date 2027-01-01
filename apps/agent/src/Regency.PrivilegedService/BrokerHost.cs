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
        var logon = new SecurityIdentifier((string)root.GetValue("Logon")!);
        using var system = root.OpenSubKey("System") ?? throw new UnauthorizedAccessException();
        var secret = ProtectedData.Unprotect((byte[])system.GetValue("ServiceKey")!, enrollment.ToByteArray(), DataProtectionScope.LocalMachine);
        var acl = BrokerPolicy.PipeAcl(service, logon);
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
                    try { await Serve(pipe, secret, device, enrollment, user, logon, journal, deadline.Token); }
                    catch (Exception e) when (e is IOException or UnauthorizedAccessException or CryptographicException
                        or InvalidDataException or JsonException or OperationCanceledException) { pipe.Close(); }
                }
            }
            catch (OperationCanceledException) when (_stop.IsCancellationRequested) { }
            finally { CryptographicOperations.ZeroMemory(secret); }
        }
    }

    internal static Task Serve(NamedPipeServerStream pipe, byte[] secret, Guid device, Guid enrollment,
        SecurityIdentifier user, SecurityIdentifier logon, ActionJournal journal, CancellationToken ct)
    {
        bool Verify()
        {
            var ok = false;
            pipe.RunAsClient(() =>
            {
                using var peer = WindowsIdentity.GetCurrent(true);
                ok = peer?.User == user && !new WindowsPrincipal(peer!).IsInRole(WindowsBuiltInRole.Administrator)
                    && Enrollment.Logon(peer!) == logon;
            });
            return ok;
        }
        return BrokerProtocol.Serve(pipe, secret, Verify, request =>
        {
            if (request.Device != device) return BrokerReply.Deny("E_AUTH_FAILED");
            using var root = Registry.LocalMachine.OpenSubKey(BrokerProtocol.RegistryPath);
            if (root?.GetValue("Enrollment") as string != enrollment.ToString()) return BrokerReply.Deny("E_AUTH_FAILED");
            return Handle(new ApprovedActions(root.GetValue("ApprovedActions") as string[]), request, journal);
        }, ct);
    }

    internal static BrokerReply Handle(ApprovedActions approved, BrokerRequest request, ActionJournal journal)
    {
        if (request.Action == "status") return BrokerReply.Ok(new { provisioned = true,
            capabilities = approved.Names.Where(name => name != "native_interactive") });
        if (request.Action is "service_query" or "service_control")
            return BrokerPolicy.RunService(approved, request, journal, action => action.Execute());
        if (request.Action == "process_start")
            return BrokerPolicy.RunProcess(approved, request, journal);
        if (request.Action is "file_read_text" or "file_write_text")
            return BrokerPolicy.RunFile(approved, request, journal);
        if (request.Arguments.ValueKind != JsonValueKind.Object ||
            !request.Arguments.TryGetProperty("target", out var target) || target.ValueKind != JsonValueKind.String ||
            !approved.Allows(request.Action, target.GetString()!))
            return BrokerReply.Deny("E_SCOPE_DENIED");
        return BrokerReply.Deny("E_NOT_IMPLEMENTED");
    }

    protected override void OnStop()
    {
        _stop.Cancel();
        _listener?.GetAwaiter().GetResult();
    }
}
