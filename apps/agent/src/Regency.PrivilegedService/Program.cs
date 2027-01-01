using System.ServiceProcess;
using Regency.PrivilegedService;

if (args.Length > 0 && args[0] == "enroll")
{
    if (args.Length != 3 || !Guid.TryParse(args[1], out var device) || device == Guid.Empty)
        throw new ArgumentException("Usage: Regency.PrivilegedService enroll <device-guid> <path-to-Regency.Agent.exe>");
    Enrollment.Create(device, args[2]);
    return;
}
if (args.Length != 0 || Environment.UserInteractive) throw new InvalidOperationException("Use the Windows service manager.");
ServiceBase.Run(new BrokerHost());
