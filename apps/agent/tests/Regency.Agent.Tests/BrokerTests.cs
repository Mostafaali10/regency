using System.IO.Pipes;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using Regency.Agent.Journal;
using Regency.PrivilegedService;
using Xunit;

namespace Regency.Agent.Tests;

public class BrokerTests
{
    [Fact]
    public void PipeOnlyAllowsEnrolledLogonToExchangeData()
    {
        var logon = new SecurityIdentifier("S-1-5-5-1-2");
        var service = new SecurityIdentifier("S-1-5-80-1-2-3-4-5");
        var acl = BrokerPolicy.PipeAcl(service, logon);
        Assert.True(acl.AreAccessRulesProtected);
        var rules = acl.GetAccessRules(true, false, typeof(SecurityIdentifier)).Cast<PipeAccessRule>().ToArray();
        Assert.Equal(3, rules.Length);
        var peer = Assert.Single(rules, r => r.IdentityReference.Equals(logon));
        Assert.Equal(AccessControlType.Allow, peer.AccessControlType);
        Assert.Equal(PipeAccessRights.ReadData | PipeAccessRights.WriteData | PipeAccessRights.Synchronize, peer.PipeAccessRights);
    }

    [Fact]
    public void LocalRestartRequiresAuthenticatedPeerExactTargetAndDurableReservation()
    {
        var folder = Directory.CreateTempSubdirectory();
        try
        {
            var sid = new SecurityIdentifier("S-1-5-5-1-2");
            var journal = new ActionJournal(folder.FullName);
            var key = RandomNumberGenerator.GetBytes(32);
            var policy = new BrokerPolicy(sid, Guid.NewGuid(), journal);
            var action = Guid.NewGuid().ToString();
            var challenge = RandomNumberGenerator.GetBytes(32);
            var target = Guid.NewGuid();
            var tag = policy.Tag(key, challenge, action, target);
            var allowed = true;
            var calls = 0;
            bool Attempt(SecurityIdentifier caller, Guid resource, byte[] proof) =>
                policy.TryRestart(caller, key, challenge, action, resource, proof,
                    () => allowed && resource == target, () => ++calls);
            Assert.False(Attempt(sid, target, new byte[32]));
            Assert.False(Attempt(new SecurityIdentifier("S-1-5-5-1-3"), target, tag));
            var other = Guid.NewGuid();
            Assert.False(Attempt(sid, other, policy.Tag(key, challenge, action, other)));
            allowed = false;
            Assert.False(Attempt(sid, target, tag));
            allowed = true;
            Assert.True(Attempt(sid, target, tag));
            Assert.False(Attempt(sid, target, tag));
            Assert.Equal(1, calls);
        }
        finally { folder.Delete(true); }
    }
}
