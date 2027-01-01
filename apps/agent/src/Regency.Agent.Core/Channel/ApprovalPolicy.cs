namespace Regency.Agent.Core.Channel;

public static class ApprovalPolicy
{
    public static bool NeedsApproval(string tool) => tool == "fs_delete";
}
