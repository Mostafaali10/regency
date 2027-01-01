using System.Text.Json;
using System.Windows.Automation;

namespace Regency.Agent.Native;

public sealed partial class Desktop
{
    private static IEnumerable<(AutomationElement Element, int Depth)> Walk(AutomationElement parent, int depth, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        yield return (parent, depth);
        if (depth == 12) yield break;
        var walker = TreeWalker.ControlViewWalker;
        for (var child = walker.GetFirstChild(parent); child != null; child = walker.GetNextSibling(child))
            foreach (var item in Walk(child, depth + 1, ct)) yield return item;
    }

    private static bool Filter(AutomationElement.AutomationElementInformation info, JsonElement a) =>
        Matches(info.Name, Str(a, "name")) && info.Name.Contains(Str(a, "nameContains") ?? "", StringComparison.OrdinalIgnoreCase)
        && Matches(info.AutomationId, Str(a, "automationId")) && Matches(info.ClassName, Str(a, "className"))
        && Matches(info.ControlType.ProgrammaticName.Split('.').Last(), Str(a, "controlType"));

    private static object Snapshot(Window target, JsonElement args, bool find, CancellationToken ct)
    {
        var root = AutomationElement.FromHandle((nint)target.hwnd) ?? throw new DesktopError("E_WINDOW_NOT_FOUND");
        var limit = Math.Clamp(Num(args, "limit", find ? 20 : 250), 1, find ? 100 : 3000);
        var nodes = new List<object>();
        foreach (var (element, depth) in Walk(root, 0, ct).Take(3000))
        {
            var info = element.Current;
            if (find && !Filter(info, args)) continue;
            var rect = info.BoundingRectangle;
            nodes.Add(new { depth, name = info.IsPassword ? "" : info.Name, automationId = info.AutomationId,
                className = info.ClassName, controlType = info.ControlType.ProgrammaticName.Split('.').Last(),
                enabled = info.IsEnabled, bounds = rect.IsEmpty ? null : new { rect.X, rect.Y, rect.Width, rect.Height } });
            if (nodes.Count == limit) break;
        }
        if (JsonSerializer.SerializeToUtf8Bytes(nodes).Length > 1000000) throw new DesktopError("E_RANGE_TOO_LARGE");
        return new { window = target, nodes };
    }
}
