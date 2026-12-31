using Xunit;
using System.Text.Json;
using Regency.Agent.Core.Channel;

namespace Regency.Agent.Tests;

public sealed class ApprovalPolicyTests : IDisposable
{
    private readonly string _root = Directory.CreateTempSubdirectory().FullName;
    public void Dispose() => Directory.Delete(_root, true);

    private bool Automatic(string path, string mode = "create", string content = "text", string tool = "fs_write") =>
        ApprovalPolicy.AutoApproves(tool, JsonSerializer.SerializeToElement(new { path, content, mode }),
            new Regency.Agent.Core.Tools.FsTools(new[] { _root }, _root));

    [Theory]
    [InlineData("fs_write", false)]
    [InlineData("run_command", false)]
    [InlineData("fs_delete", true)]
    public void OnlyDeleteRequiresALocalDecision(string tool, bool expected) =>
        Assert.Equal(expected, ApprovalPolicy.NeedsApproval(tool));

    [Theory]
    [InlineData("create")]
    [InlineData("overwrite")]
    [InlineData("append")]
    public void D06_OnlyNewWorkspaceDataIsAutomatic(string mode)
    {
        var path = Path.Combine(_root, "new.txt");
        Assert.True(Automatic(path, mode));
        Assert.False(Automatic(path, mode, "data\0binary"));
        Assert.False(Automatic(path, mode, tool: "fs_delete"));
        Assert.False(Automatic(path, mode, tool: "run_command"));
        Assert.False(Automatic("", mode));
        File.WriteAllText(path, "here");
        Assert.False(Automatic(path, mode));
    }

    [Theory]
    [InlineData("CON.txt")]
    [InlineData("lpt1.txt")]
    [InlineData("AUX .txt")]
    public void D06_DeviceNamesAreNeverData(string name) =>
        Assert.False(Automatic(Path.Combine(_root, name)));

    [Fact]
    public void D06_EmptyFilesStillCountTowardsQuota()
    {
        for (var n = 0; n < 256; n++) File.WriteAllText(Path.Combine(_root, n + ".txt"), "");
        Assert.False(Automatic(Path.Combine(_root, "extra.txt")));
    }
}
