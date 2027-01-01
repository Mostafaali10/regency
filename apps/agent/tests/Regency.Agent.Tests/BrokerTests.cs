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
    [InlineData("service_query")]
    [InlineData("service_control")]
    [InlineData("process_start")]
    [InlineData("file_read_text")]
    [InlineData("file_write_text")]
    public async Task PipeDispatchRequiresApprovalAndReservesOnce(string action)
    {
        var folder = Directory.CreateTempSubdirectory();
        try
        {
            var journal = new ActionJournal(folder.FullName);
            var device = Guid.NewGuid();
            var id = Guid.NewGuid().ToString("N");
            var key = $"{device:N}/{id}";
            var target = action switch
            {
                "process_start" => Path.Combine(Environment.SystemDirectory, "whoami.exe"),
                "service_query" => "RpcSs",
                "file_read_text" or "file_write_text" => Path.Combine(folder.FullName, "approved.txt"),
                _ => "Missing" + id
            };
            if (action.StartsWith("file_")) File.WriteAllText(target, "original text");
            object args = action switch
            {
                "service_control" => new { target, operation = "start" },
                "file_write_text" => new { target, text = "new" },
                _ => new { target }
            };
            var approved = new ApprovedActions([$"{action}:{target}"]);
            async Task<BrokerReply> Send(ApprovedActions rules, object input)
            {
                var secret = RandomNumberGenerator.GetBytes(32);
                var name = Guid.NewGuid().ToString("N");
                using var ct = new CancellationTokenSource(5000);
                using var server = new NamedPipeServerStream(name, PipeDirection.InOut, 1, PipeTransmissionMode.Byte,
                    PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
                using var client = new NamedPipeClientStream(".", name, PipeDirection.InOut, PipeOptions.Asynchronous);
                await Task.WhenAll(server.WaitForConnectionAsync(ct.Token), client.ConnectAsync(ct.Token));
                var serve = service::Regency.Protocol.BrokerProtocol.Serve(server, secret, () => true,
                    request => BrokerHost.Handle(rules, request, journal), ct.Token);
                var reply = await BrokerProtocol.Exchange(client, secret,
                    new(device, action, id, JsonSerializer.SerializeToElement(input)), ct.Token);
                await serve;
                return reply;
            }

            Assert.Equal("E_SCOPE_DENIED", (await Send(new([$"{action}:other"]), args)).Error);
            Assert.Equal("E_SCOPE_DENIED", (await Send(approved, new { target, executable = "other.exe" })).Error);
            Assert.Null(journal.Query(key));
            var result = await Send(approved, args);
            Assert.Equal(action == "service_control" ? "E_SERVICE_FAILED" : null, result.Error);
            if (action == "service_query") Assert.Equal("Running", result.Result.GetProperty("status").GetString());
            if (action == "file_read_text") Assert.Equal("original text", result.Result.GetProperty("text").GetString());
            if (action == "file_write_text") Assert.Equal("new", File.ReadAllText(target));
            if (action == "process_start") Assert.True(result.Result.GetProperty("pid").GetInt32() > 0);
            Assert.Equal(action == "service_control" ? JournalState.Failed : JournalState.Done, journal.Query(key)?.State);
            Assert.Equal("E_REPLAY", (await Send(approved, args)).Error);
        }
        finally { folder.Delete(true); }
    }

    [Fact]
    public void FileWriteRefusesUnapprovedAndAliasedPathsBeforeReservation()
    {
        var folder = Directory.CreateTempSubdirectory();
        try
        {
            var journal = new ActionJournal(folder.FullName);
            var device = Guid.NewGuid();
            var id = Guid.NewGuid().ToString("N");
            var path = Path.Combine(folder.FullName, "approved.txt");
            var alias = Path.Combine(folder.FullName, "..", folder.Name, "approved.txt");
            var approved = new ApprovedActions([$"file_write_text:{path}", $"file_write_text:{alias}"]);
            foreach (var target in new[] { path + ".other", alias, path + ":stream" })
            {
                var reply = BrokerHost.Handle(approved, new(device, "file_write_text", id,
                    JsonSerializer.SerializeToElement(new { target, text = "blocked" })), journal);
                Assert.Equal("E_SCOPE_DENIED", reply.Error);
                Assert.Null(journal.Query($"{device:N}/{id}"));
            }
            Assert.False(File.Exists(path));
            Assert.False(File.Exists(path + ".other"));
        }
        finally { folder.Delete(true); }
    }

    public sealed class EnrolledBrokerFactAttribute : FactAttribute
    {
        public EnrolledBrokerFactAttribute()
        {
            using var root = Microsoft.Win32.Registry.LocalMachine.OpenSubKey(BrokerProtocol.RegistryPath);
            using var broker = new System.ServiceProcess.ServiceController(BrokerProtocol.Service);
            if (root?.GetValue("ApprovedActions") is not string[] rules || !rules.Contains("service_query:RpcSs"))
                Skip = "Requires an enrolled elevated broker with service_query:RpcSs approved.";
            else
            {
                try
                {
                    if (broker.Status != System.ServiceProcess.ServiceControllerStatus.Running)
                        Skip = "Elevated broker is stopped.";
                }
                catch (InvalidOperationException) { Skip = "Elevated broker is unavailable."; }
            }
            if (Skip != null) DisplayName = $"{nameof(InstalledBrokerQueriesAndRefusesReplay)} - {Skip}";
        }
    }

    [EnrolledBrokerFact]
    public async Task InstalledBrokerQueriesAndRefusesReplay()
    {
        using var root = Microsoft.Win32.Registry.LocalMachine.OpenSubKey(BrokerProtocol.RegistryPath);
        var client = new Regency.Agent.Core.Privileged.BrokerClient(Guid.Parse((string)root!.GetValue("Device")!));
        var id = Guid.NewGuid().ToString("N");
        var args = JsonSerializer.SerializeToElement(new { target = "RpcSs" });
        var reply = await client.Request("service_query", id, args, CancellationToken.None);
        Assert.Null(reply.Error);
        Assert.Equal("Running", reply.Result.GetProperty("status").GetString());
        Assert.Equal("E_REPLAY", (await client.Request("service_query", id, args, CancellationToken.None)).Error);
    }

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
    public void InteractiveWorkerRequiresItsOwnExactRuleAndReservation()
    {
        var folder = Directory.CreateTempSubdirectory();
        try
        {
            var journal = new ActionJournal(folder.FullName);
            var device = Guid.NewGuid();
            var target = Path.Combine(Environment.SystemDirectory, "whoami.exe");
            const string id = "interactive-test-01";
            var key = $"{device:N}/{id}";
            var starts = 0;
            int Start(string path)
            {
                Assert.Equal(target, path);
                Assert.Equal(JournalState.InProgress, journal.Query(key)?.State);
                starts++;
                return 42;
            }
            var rules = new ApprovedActions([$"process_start:{target}", $"native_interactive:{target}.exe"]);
            string? Call(object args) => BrokerHost.Handle(rules, new(device, "native_interactive", id,
                JsonSerializer.SerializeToElement(args)), journal, Start).Error;

            Assert.Equal("E_SCOPE_DENIED", Call(new { target }));
            rules = new ApprovedActions([$"native_interactive:{target}"]);
            Assert.Equal("E_SCOPE_DENIED", Call(new { target, arguments = "extra" }));
            Assert.Null(journal.Query(key));
            Assert.Equal(0, starts);
            Assert.Null(Call(new { target }));
            Assert.Equal(JournalState.Done, journal.Query(key)?.State);
            Assert.Equal("E_REPLAY", Call(new { target }));
            Assert.Equal(1, starts);
        }
        finally { folder.Delete(true); }
    }

    [Fact]
    public void BrokerRequiresExactLocalApprovalBeforeExecution()
    {
        var folder = Directory.CreateTempSubdirectory();
        var journal = new ActionJournal(folder.FullName);
        var policy = new ApprovedActions(["service_query:sample"]);
        string? Check(string action, object args) =>
            BrokerHost.Handle(policy, new(Guid.NewGuid(), action, "test-action-0001", JsonSerializer.SerializeToElement(args)),
                journal).Error;

        try
        {
            Assert.Equal("E_SCOPE_DENIED", Check("service_query", new { }));
            Assert.Equal("E_SCOPE_DENIED", Check("service_query", new { target = "other" }));
            Assert.Equal("E_SCOPE_DENIED", Check("service_control", new { target = "sample" }));
            Assert.Equal("E_SCOPE_DENIED", Check("service_control", new { target = "sample", operation = "stop" }));
        }
        finally { folder.Delete(true); }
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
