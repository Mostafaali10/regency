using System.Text.Json;
using Regency.Agent.Core.Tools;

namespace Regency.Agent.Core.Channel;

public static class ApprovalPolicy
{
    public static bool NeedsApproval(string tool) => tool == "fs_delete";

    // Legacy create-only tokens have narrower rights than a consented write.
    public static bool AutoApproves(string tool, JsonElement args, FsTools fs) =>
        tool == "fs_write" && args.ValueKind == JsonValueKind.Object &&
        args.TryGetProperty("path", out var path) && path.ValueKind == JsonValueKind.String &&
        args.TryGetProperty("content", out var content) && content.ValueKind == JsonValueKind.String &&
        fs.CanCreateData(path.GetString()!, content.GetString()!);
}
