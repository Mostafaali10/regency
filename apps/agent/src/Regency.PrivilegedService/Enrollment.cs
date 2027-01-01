using Microsoft.Win32;
using Regency.Protocol;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;

namespace Regency.PrivilegedService;

internal static class Enrollment
{
    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool GetTokenInformation(Microsoft.Win32.SafeHandles.SafeAccessTokenHandle token,
        int infoClass, IntPtr buffer, int size, out int required);

    internal static SecurityIdentifier Logon(WindowsIdentity identity)
    {
        const int tokenLogonSid = 28;
        using var token = identity.AccessToken;
        GetTokenInformation(token, tokenLogonSid, IntPtr.Zero, 0, out var size);
        if (size is < 16 or > 4096) throw new UnauthorizedAccessException();
        var buffer = Marshal.AllocHGlobal(size);
        try
        {
            if (!GetTokenInformation(token, tokenLogonSid, buffer, size, out _) || Marshal.ReadInt32(buffer) != 1)
                throw new UnauthorizedAccessException();
            return new SecurityIdentifier(Marshal.ReadIntPtr(buffer, IntPtr.Size));
        }
        finally { Marshal.FreeHGlobal(buffer); }
    }

    internal static void Create(Guid device, string agentPath)
    {
        using var identity = WindowsIdentity.GetCurrent();
        if (!new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator) || identity.IsSystem)
            throw new UnauthorizedAccessException();
        // The broker refuses any caller that is not this image, so it is recorded once, here, and
        // never guessed later. A relative path or a non-exe is a caller mistake, not a default.
        if (string.IsNullOrWhiteSpace(agentPath) || !Path.IsPathFullyQualified(agentPath) ||
            !Path.GetFileName(agentPath).EndsWith(".exe", StringComparison.OrdinalIgnoreCase))
            throw new ArgumentException("The agent image path must be a fully qualified .exe.", nameof(agentPath));
        var sid = identity.User!;
        var logon = Logon(identity);
        var acl = new RegistrySecurity();
        acl.SetAccessRuleProtection(true, false);
        foreach (var type in new[] { WellKnownSidType.LocalSystemSid, WellKnownSidType.BuiltinAdministratorsSid })
            acl.AddAccessRule(new RegistryAccessRule(new SecurityIdentifier(type, null), RegistryRights.FullControl,
                InheritanceFlags.ContainerInherit, PropagationFlags.None, AccessControlType.Allow));
        acl.AddAccessRule(new RegistryAccessRule(sid, RegistryRights.ReadKey, AccessControlType.Allow));
        using var root = Registry.LocalMachine.CreateSubKey(BrokerProtocol.RegistryPath, RegistryKeyPermissionCheck.ReadWriteSubTree,
            RegistryOptions.None, acl);
        root.SetAccessControl(acl);
        var enrollment = Guid.NewGuid();
        var secret = RandomNumberGenerator.GetBytes(32);
        try
        {
            root.DeleteValue("Enrollment", false);
            root.SetValue("Device", device.ToString());
            root.SetValue("User", sid.Value);
            root.SetValue("Logon", logon.Value);
            root.SetValue("AgentPath", Path.GetFullPath(agentPath));
            // Re-running enrollment for the same device keeps the approvals a person already
            // granted. A different device starts with none.
            string[] keep = root.GetValue("Device") as string == device.ToString()
                ? root.GetValue("ApprovedActions") as string[] ?? []
                : [];
            root.SetValue("ApprovedActions", keep, RegistryValueKind.MultiString);
            root.SetValue("ClientKey", ProtectedData.Protect(secret, enrollment.ToByteArray(), DataProtectionScope.CurrentUser));
            using var restricted = root.CreateSubKey("System");
            restricted.SetValue("ServiceKey", ProtectedData.Protect(secret, enrollment.ToByteArray(), DataProtectionScope.LocalMachine));
            root.SetValue("Enrollment", enrollment.ToString());
        }
        finally { CryptographicOperations.ZeroMemory(secret); }
    }
}
