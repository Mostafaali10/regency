using Xunit;
using Regency.Agent.Core.Tools;
using Regency.Agent.Core.Channel;

namespace Regency.Agent.Tests;

public sealed class ApprovalPolicyTests : IDisposable
{
    private readonly string _root = Directory.CreateTempSubdirectory().FullName;
    public void Dispose() => Directory.Delete(_root, true);

    private bool CanCreate(string path, string content = "text") =>
        new FsTools(new[] { _root }, _root).CanCreateData(path, content);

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
    public async Task LegacyCreateOnlyWritesKeepTheirWorkspaceLimits(string mode)
    {
        var path = Path.Combine(_root, "new.txt");
        var fs = new FsTools(new[] { _root }, _root);
        Assert.True(CanCreate(path));
        Assert.False(CanCreate(path, "data\0binary"));
        Assert.False(CanCreate(""));
        Assert.True((await fs.WriteAsync(path, "here", mode, false, mayReplace: false)).Ok);
        Assert.False(CanCreate(path));
        Assert.False((await fs.WriteAsync(path, "replacement", mode, false, mayReplace: false)).Ok);
        Assert.Equal("here", File.ReadAllText(path));
    }

    [Theory]
    [InlineData("CON.txt")]
    [InlineData("lpt1.txt")]
    [InlineData("AUX .txt")]
    public void D06_DeviceNamesAreNeverData(string name) =>
        Assert.False(CanCreate(Path.Combine(_root, name)));

    [Fact]
    public void D06_EmptyFilesStillCountTowardsQuota()
    {
        for (var n = 0; n < 256; n++) File.WriteAllText(Path.Combine(_root, n + ".txt"), "");
        Assert.False(CanCreate(Path.Combine(_root, "extra.txt")));
    }
}
