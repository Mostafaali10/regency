extern alias service;
using System.IO.Pipes;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using Regency.Agent.Journal;
using service::Regency.PrivilegedService;
using Regency.Protocol;
using System.Text.Json;
using Xunit;

namespace Regency.Agent.Tests;

public class BrokerTests
{
    [Theory]
    [InlineData("service_query", """{"target":"sample"}""", false)]
    [InlineData("service_control", """{"target":"sample","operation":"stop"}""", false)]
    [InlineData("service_control", """{"target":"sample","operation":"start"}""", true)]
    public void ApprovalPrecedesReservationAndExecutionCannotRepeat(string name, string json, bool fail)
    {
        var folder = Directory.CreateTempSubdirectory();
        try
        {
            var request = new service::Regency.Protocol.BrokerRequest(Guid.NewGuid(), name, "test-action-0001",
                JsonSerializer.Deserialize<JsonElement>(json));
            var calls = 0;
            string Execute(ServiceAction action)
            {
                calls++;
                Assert.Equal("sample", action.Target);
                if (fail) throw new InvalidOperationException();
                return "Stopped";
            }
            string? Attempt(ApprovedActions policy) =>
                BrokerPolicy.RunService(policy, request, new ActionJournal(folder.FullName), Execute).Error;
            Assert.Equal("E_SCOPE_DENIED", Attempt(new()));
            Assert.Equal(0, calls);
            var approved = new ApprovedActions([$"{name}:sample"]);
            Assert.Equal(fail ? "E_SERVICE_FAILED" : null, Attempt(approved));
            Assert.Equal("E_REPLAY", Attempt(approved));
            Assert.Equal(1, calls);
        }
        finally { folder.Delete(true); }
    }

    [Theory]
    [InlineData("start", "Start")]
    [InlineData("stop", "Stop")]
    [InlineData("restart", "Restart")]
    public void ControlSelectsOnlyTheRequestedOperation(string operation, string expected)
    {
        var args = JsonSerializer.SerializeToElement(new { target = "sample", operation });
        var parsed = ServiceAction.Parse("service_control", args);
        Assert.Equal(expected, parsed?.Operation.ToString());
    }

    [Theory]
    [InlineData("service_query", """{"target":"sample","operation":"stop"}""")]
    [InlineData("service_control", """{"target":"sample"}""")]
    [InlineData("service_control", """{"target":"sample","operation":"delete"}""")]
    [InlineData("service_control", """{"target":"sample","operation":1}""")]
    [InlineData("service_control", """{"target":"sample","operation":"start","args":[]}""")]
    [InlineData("service_query", """{"target":"sample","target":"other"}""")]
    [InlineData("service_query", """{"target":"../sample"}""")]
    [InlineData("service_query", """{"target":false}""")]
    public void InvalidServiceArgumentsAreRejected(string action, string json)
    {
        Assert.Null(ServiceAction.Parse(action, JsonSerializer.Deserialize<JsonElement>(json)));
    }

    [Fact]
    public void BrokerRequiresExactLocalApprovalBeforeExecution()
    {
        var policy = new ApprovedActions(["service_query:sample"]);
        string? Check(string action, object args) =>
            BrokerHost.Handle(policy, new(Guid.NewGuid(), action, "test-action-0001", JsonSerializer.SerializeToElement(args))).Error;

        Assert.Equal("E_SCOPE_DENIED", Check("service_query", new { }));
        Assert.Equal("E_SCOPE_DENIED", Check("service_query", new { target = "other" }));
        Assert.Equal("E_SCOPE_DENIED", Check("service_control", new { target = "sample" }));
        Assert.Equal("E_SCOPE_DENIED", Check("service_control", new { target = "sample", operation = "stop" }));
    }

    [Fact]
    public void NoActionsAreEnabledAtEnrollment()
    {
        var policy = new ApprovedActions();
        Assert.Empty(policy.Names);
        foreach (var action in new[] { "service_query", "service_control", "process_start", "file_read_text",
            "file_write_text", "native_interactive", "run", "SERVICE_QUERY" })
            Assert.False(policy.Allows(action, "sample"));
        Assert.Throws<InvalidDataException>(() => new ApprovedActions(["run:sample"]));
    }

    [Fact]
    public async Task AuthenticatedStatusRequiresTheMatchingKey()
    {
        var secret = RandomNumberGenerator.GetBytes(32);
        async Task Probe(byte[] clientKey)
        {
            var name = Guid.NewGuid().ToString("N");
            using var ct = new CancellationTokenSource(5000);
            using var server = new NamedPipeServerStream(name, PipeDirection.InOut, 1, PipeTransmissionMode.Byte,
                PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
            using var client = new NamedPipeClientStream(".", name, PipeDirection.InOut, PipeOptions.Asynchronous);
            await Task.WhenAll(server.WaitForConnectionAsync(ct.Token), client.ConnectAsync(ct.Token));
            var serve = service::Regency.Protocol.BrokerProtocol.Serve(server, secret, () => true,
                request => service::Regency.Protocol.BrokerReply.Ok(new { action = request.Action }), ct.Token);
            try
            {
                var reply = await BrokerProtocol.Exchange(client, clientKey, new BrokerRequest(Guid.NewGuid(), "status", "",
                    JsonSerializer.SerializeToElement(new { })), ct.Token);
                Assert.Equal("status", reply.Result.GetProperty("action").GetString());
            }
            finally
            {
                client.Close();
                try { await serve; } catch (IOException) when (clientKey != secret) { }
            }
        }
        await Probe(secret);
        await Assert.ThrowsAsync<CryptographicException>(() => Probe(RandomNumberGenerator.GetBytes(32)));
    }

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
