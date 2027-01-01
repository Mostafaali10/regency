namespace Regency.PrivilegedService;

internal sealed class ApprovedActions
{
    private readonly HashSet<(string Action, string Target)> _rules = [];
    internal ApprovedActions(IEnumerable<string>? entries = null)
    {
        foreach (var entry in entries ?? [])
        {
            var parts = entry.Split(':', 2);
            if (parts.Length != 2 || string.IsNullOrWhiteSpace(parts[1]) || parts[0] is not
                ("service_query" or "service_control" or "process_start" or "file_read_text" or "file_write_text" or "native_interactive"))
                throw new InvalidDataException();
            _rules.Add((parts[0], parts[1]));
        }
    }
    internal IEnumerable<string> Names => _rules.Select(rule => rule.Action).Distinct().Order();
    internal bool Allows(string action, string target) => _rules.Contains((action, target));
}
