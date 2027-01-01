using System.ServiceProcess;
using Regency.PrivilegedService;

if (args is ["enroll", var id] && Guid.TryParse(id, out var device) && device != Guid.Empty)
{
    Enrollment.Create(device);
    return;
}
if (args.Length != 0 || Environment.UserInteractive) throw new InvalidOperationException("Use the Windows service manager.");
ServiceBase.Run(new BrokerHost());
