using System.Buffers.Binary;
using System.IO.Pipes;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using Regency.Agent.Journal;

namespace Regency.PrivilegedService;

// Local-only policy checks for the inert P7-02 adapter. No wire listener or caller-selected verb.
internal sealed class BrokerPolicy(SecurityIdentifier logon, Guid enrollment, ActionJournal journal)
{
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
            secret.Length != 32 || actionId.Length is < 16 or > 64 ||
            actionId.Any(c => !char.IsAsciiLetterOrDigit(c) && c != '-' && c != '_') ||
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
