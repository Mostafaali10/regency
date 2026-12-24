using Xunit;
using System.Text.Json;
using Regency.Agent.Core.Channel;

namespace Regency.Agent.Tests;

/// <summary>
/// What the machine answers itself. A plain create cannot replace anything that exists, so it runs
/// without a window; everything that can destroy or replace still stops and asks.
/// </summary>
public sealed class ApprovalPolicyTests
{
    private static JsonElement Args(string json) => JsonDocument.Parse(json).RootElement.Clone();

    [Fact]
    public void APlainCreateRunsWithoutAWindow()
    {
        Assert.True(ApprovalPolicy.AutoApproves("fs_write", Args("{\"path\":\"C:\\\\x\\\\new.txt\",\"content\":\"hi\"}")));
        Assert.True(ApprovalPolicy.AutoApproves("fs_write", Args("{\"path\":\"C:\\\\x\\\\new.txt\",\"content\":\"hi\",\"mode\":\"create\"}")));
    }

    [Theory]
    [InlineData("{\"path\":\"C:\\\\x\\\\a.txt\",\"content\":\"hi\",\"mode\":\"overwrite\"}")]
    [InlineData("{\"path\":\"C:\\\\x\\\\a.txt\",\"content\":\"hi\",\"mode\":\"append\"}")]
    public void AWriteThatCanReplaceSomethingStillAsks(string args)
    {
        Assert.False(ApprovalPolicy.AutoApproves("fs_write", Args(args)));
    }

    [Theory]
    [InlineData("fs_delete")]
    [InlineData("run_command")]
    public void DeletingAndRunningAlwaysAsk(string tool)
    {
        Assert.False(ApprovalPolicy.AutoApproves(tool, Args("{\"path\":\"C:\\\\x\\\\a.txt\"}")));
    }
}
