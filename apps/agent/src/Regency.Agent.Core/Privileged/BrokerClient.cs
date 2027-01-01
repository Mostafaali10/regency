using Microsoft.Win32;
using Regency.Protocol;
using System.IO.Pipes;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text.Json;

namespace Regency.Agent.Core.Privileged;

internal sealed class BrokerClient(Guid device)
{
    internal async Task<BrokerReply> Request(string action, string actionId, JsonElement args, CancellationToken ct)
    {
        using var root = Registry.LocalMachine.OpenSubKey(BrokerProtocol.RegistryPath);
        if (device == Guid.Empty || root == null || !Guid.TryParse(root.GetValue("Enrollment") as string, out var enrollment)
            || root.GetValue("Device") as string != device.ToString())
            return BrokerReply.Deny("E_NOT_IMPLEMENTED");
        var key = ProtectedData.Unprotect((byte[])root.GetValue("ClientKey")!, enrollment.ToByteArray(), DataProtectionScope.CurrentUser);
        try
        {
            using var deadline = CancellationTokenSource.CreateLinkedTokenSource(ct);
            deadline.CancelAfter(8000);
            using var pipe = new NamedPipeClientStream(".", BrokerProtocol.Pipe(enrollment),
                PipeAccessRights.ReadData | PipeAccessRights.WriteData | PipeAccessRights.Synchronize,
                PipeOptions.Asynchronous, TokenImpersonationLevel.Identification, HandleInheritability.None);
            await pipe.ConnectAsync(1500, deadline.Token);
            return await BrokerProtocol.Exchange(pipe, key, new BrokerRequest(device, action, actionId, args), deadline.Token);
        }
        catch (TimeoutException) { return BrokerReply.Deny("E_TIMEOUT"); }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested) { return BrokerReply.Deny("E_TIMEOUT"); }
        catch (CryptographicException) { return BrokerReply.Deny("E_AUTH_FAILED"); }
        finally { CryptographicOperations.ZeroMemory(key); }
    }
}
