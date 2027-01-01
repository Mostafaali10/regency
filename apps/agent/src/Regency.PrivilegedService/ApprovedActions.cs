namespace Regency.PrivilegedService;

internal sealed class ApprovedActions
{
    // A SYSTEM worker started on any of these is a SYSTEM shell on the desktop, which is a full
    // compromise by construction. They are refused here, where the approved list is parsed, so an
    // entry already written to the registry can never run. Any code that writes approvals must
    // call ShellTarget and refuse them too.
    private static readonly string[] ShellTargets =
        ["cmd", "powershell", "pwsh", "mshta", "rundll32", "regsvr32", "wscript", "cscript", "conhost", "wsl", "bash"];

    private readonly HashSet<(string Action, string Target)> _rules = [];

    internal ApprovedActions(IEnumerable<string>? entries = null)
    {
        foreach (var entry in entries ?? [])
        {
            var parts = entry.Split(':', 2);
            if (parts.Length != 2 || string.IsNullOrWhiteSpace(parts[1]) || !Protocol.BrokerProtocol.IsAction(parts[0]))
                throw new InvalidDataException();
            if (ShellTarget(parts[0], parts[1])) continue;
            _rules.Add((parts[0], parts[1]));
        }
    }

    internal static bool ShellTarget(string action, string target)
    {
        if (action is not ("process_start" or "native_interactive")) return false;
        var name = Path.GetFileName(target);
        if (name.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) name = name[..^4];
        return ShellTargets.Contains(name, StringComparer.OrdinalIgnoreCase);
    }

    internal IEnumerable<string> Names => _rules.Select(rule => rule.Action).Distinct().Order();
    internal bool Allows(string action, string target) => _rules.Contains((action, target));
}
