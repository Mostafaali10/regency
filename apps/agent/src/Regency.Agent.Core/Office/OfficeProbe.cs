using System.Diagnostics;
using System.Runtime.InteropServices;
using Regency.Agent.Core.Tools;

namespace Regency.Agent.Core.Office;

internal static class OfficeProbe
{
    internal static ToolOutcome Run(string application, Stopwatch timer)
    {
        if (application is not ("word" or "excel" or "powerpoint" or "all"))
            return ToolOutcome.Failed("E_BAD_ARGS", "Unknown Office application.", timer.ElapsedMilliseconds);
        var versions = new Dictionary<string, string>();
        if (OperatingSystem.IsWindows())
        {
            foreach (var name in new[] { "word", "excel", "powerpoint" })
            {
                if (application != "all" && name != application) continue;
                var type = Type.GetTypeFromProgID(name + ".Application");
                if (type is null) continue;
                dynamic? app = Activator.CreateInstance(type);
                if (app is null) continue;
                try { versions[name] = app.Version; }
                finally
                {
                    // PowerPoint can reuse an existing instance with open presentations.
                    try { if (name != "powerpoint" || app.Presentations.Count == 0) app.Quit(); }
                    finally { Marshal.FinalReleaseComObject(app); }
                }
            }
        }
        return versions.Count == 0
            ? ToolOutcome.Failed("E_NOT_FOUND", "Office application unavailable.", timer.ElapsedMilliseconds)
            : new ToolOutcome(true, new { versions }, null, null, timer.ElapsedMilliseconds);
    }
}
