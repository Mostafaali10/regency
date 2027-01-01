using System.Buffers.Binary;
using System.IO.Pipes;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.ServiceProcess;
using System.Text;
using System.Text.Json;
using Regency.Agent.Journal;
using Regency.Protocol;

namespace Regency.PrivilegedService;

internal enum ServiceOperation { Query, Start, Stop, Restart }

internal sealed record ServiceAction(string Target, ServiceOperation Operation)
{
    internal string Execute()
    {
        using var controller = new ServiceController { ServiceName = Target };
        var timeout = TimeSpan.FromSeconds(15);
        if (Operation is ServiceOperation.Stop or ServiceOperation.Restart)
        {
            controller.Stop(stopDependentServices: false);
            controller.WaitForStatus(ServiceControllerStatus.Stopped, timeout);
        }
        if (Operation is ServiceOperation.Start or ServiceOperation.Restart)
        {
            controller.Start();
            controller.WaitForStatus(ServiceControllerStatus.Running, timeout);
        }
        return controller.Status.ToString();
    }

    internal static ServiceAction? Parse(string action, JsonElement arguments)
    {
        if (arguments.ValueKind != JsonValueKind.Object) return null;
        string? target = null, operation = null;
        foreach (var field in arguments.EnumerateObject())
        {
            if (field.Value.ValueKind != JsonValueKind.String) return null;
            switch (field.Name)
            {
                case "target" when target is null: target = field.Value.GetString(); break;
                case "operation" when operation is null: operation = field.Value.GetString(); break;
                default: return null;
            }
        }
        if (target is not { Length: > 0 and <= 80 } ||
            target.Any(c => !char.IsAsciiLetterOrDigit(c) && c is not ('_' or '-' or '.'))) return null;
        return (action, operation) switch
        {
            ("service_query", null) => new(target, ServiceOperation.Query),
            ("service_control", "start") => new(target, ServiceOperation.Start),
            ("service_control", "stop") => new(target, ServiceOperation.Stop),
            ("service_control", "restart") => new(target, ServiceOperation.Restart),
            _ => null
        };
    }
}

internal sealed class BrokerPolicy(SecurityIdentifier logon, Guid enrollment, ActionJournal journal)
{
    internal static BrokerReply RunService(ApprovedActions approvals, BrokerRequest request,
        ActionJournal journal, Func<ServiceAction, string> execute)
    {
        var action = ServiceAction.Parse(request.Action, request.Arguments);
        if (action is null || !approvals.Allows(request.Action, action.Target))
            return BrokerReply.Deny("E_SCOPE_DENIED");
        if (request.Device == Guid.Empty || !ValidId(request.ActionId))
            return BrokerReply.Deny("E_INVALID_ARGUMENT");

        var id = $"{request.Device:N}/{request.ActionId}";
        var intent = Encoding.UTF8.GetBytes($"{action.Operation}/{action.Target}");
        try { journal.Reserve(id, Convert.ToHexString(SHA256.HashData(intent))); }
        catch (InvalidOperationException) { return BrokerReply.Deny("E_REPLAY"); }
        string status;
        try { status = execute(action); }
        catch (Exception ex) when (ex is InvalidOperationException or System.ComponentModel.Win32Exception
            or System.ServiceProcess.TimeoutException or UnauthorizedAccessException)
        {
            journal.Fail(id, "service_failed");
            return BrokerReply.Deny("E_SERVICE_FAILED");
        }
        journal.Commit(id);
        return BrokerReply.Ok(new { target = action.Target, status });
    }

    private static bool ValidId(string id) => id.Length is >= 16 and <= 64 &&
        id.All(c => char.IsAsciiLetterOrDigit(c) || c is '-' or '_');

    internal static PipeSecurity PipeAcl(SecurityIdentifier service, SecurityIdentifier peer)
    {
        var acl = new PipeSecurity();
        acl.SetAccessRuleProtection(true, false);
        foreach (var identity in new[] { new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null), service })
            acl.AddAccessRule(new PipeAccessRule(identity, PipeAccessRights.FullControl, AccessControlType.Allow));
        acl.AddAccessRule(new PipeAccessRule(peer, PipeAccessRights.ReadData | PipeAccessRights.WriteData |
            PipeAccessRights.Synchronize, AccessControlType.Allow));
        return acl;
    }

    internal byte[] Tag(byte[] secret, byte[] challenge, string actionId, Guid target)
    {
        var intent = Encoding.UTF8.GetBytes($"regency.service.restart/{enrollment:D}/{logon.Value}/{target:D}/{actionId}");
        using var mac = IncrementalHash.CreateHMAC(HashAlgorithmName.SHA256, secret);
        mac.AppendData("Regency.local.intent.v1"u8);
        mac.AppendData(challenge);
        Span<byte> length = stackalloc byte[4];
        BinaryPrimitives.WriteInt32BigEndian(length, intent.Length);
        mac.AppendData(length);
        mac.AppendData(intent);
        return mac.GetHashAndReset();
    }

    internal bool TryRestart(SecurityIdentifier peer, byte[] secret, byte[] challenge, string actionId,
        Guid target, byte[] tag, Func<bool> authorized, Action restart)
    {
        if (peer != logon || enrollment == Guid.Empty || target == Guid.Empty || challenge.Length != 32 ||
            secret.Length != 32 || !ValidId(actionId) ||
            !CryptographicOperations.FixedTimeEquals(tag, Tag(secret, challenge, actionId, target)) || !authorized())
            return false;
        var id = $"{enrollment:N}/{actionId}";
        try { journal.Reserve(id, Convert.ToHexString(SHA256.HashData(tag))); }
        catch (InvalidOperationException) { return false; }
        if (!authorized()) { journal.Fail(id, "withdrawn"); return false; }
        restart();
        journal.Commit(id);
        return true;
    }
}
