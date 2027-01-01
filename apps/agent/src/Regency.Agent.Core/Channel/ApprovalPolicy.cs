namespace Regency.Agent.Core.Channel;

public static class ApprovalPolicy
{
    public static bool NeedsApproval(string tool) => Tools.ToolCatalogue.All.TryGetValue(tool, out var spec) && spec.RequiresApproval;
}
