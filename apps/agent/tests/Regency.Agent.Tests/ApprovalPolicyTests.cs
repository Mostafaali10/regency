using Xunit;
using System.Text.Json;
using Regency.Agent.Core.Channel;

namespace Regency.Agent.Tests;

/// <summary>
/// What the machine answers itself. What decides it is the disk, not the label the caller put on
/// the call: a write to a path that is not there yet cannot replace anything, and a write to a file
/// that is there is exactly what a person wants to see.
/// </summary>
public sealed class ApprovalPolicyTests
{
    private static JsonElement Args(object shape) => JsonSerializer.SerializeToElement(shape);

    private static string FreePath() =>
        Path.Combine(Path.GetTempPath(), $"regency-policy-{Guid.NewGuid():N}.txt");

    private static string ExistingFile()
    {
        var path = FreePath();
        File.WriteAllText(path, "already here");
        return path;
    }

    [Fact]
    public void AWriteToANewPathRunsWithoutAWindow()
    {
        var path = FreePath();

        Assert.True(ApprovalPolicy.AutoApproves("fs_write", Args(new { path, content = "hi" })));
        Assert.True(ApprovalPolicy.AutoApproves("fs_write", Args(new { path, content = "hi", mode = "create" })));
    }

    [Theory]
    [InlineData("overwrite")]
    [InlineData("append")]
    public void ALabelOfOverwriteOrAppendDoesNotAskWhenThereIsNothingThereYet(string mode)
    {
        var path = FreePath();

        Assert.True(ApprovalPolicy.AutoApproves("fs_write", Args(new { path, content = "hi", mode })));
    }

    [Theory]
    [InlineData("overwrite")]
    [InlineData("append")]
    public void AWriteThatWouldChangeAnExistingFileStillAsks(string mode)
    {
        var path = ExistingFile();
        try
        {
            Assert.False(ApprovalPolicy.AutoApproves("fs_write", Args(new { path, content = "hi", mode })));
        }
        finally
        {
            File.Delete(path);
        }
    }

    [Fact]
    public void ACreateAimedAtAnExistingFileIsLeftToTheToolToRefuse()
    {
        var path = ExistingFile();
        try
        {
            Assert.True(ApprovalPolicy.AutoApproves("fs_write", Args(new { path, content = "hi", mode = "create" })));
        }
        finally
        {
            File.Delete(path);
        }
    }

    [Theory]
    [InlineData("fs_delete")]
    [InlineData("run_command")]
    public void DeletingAndRunningAlwaysAsk(string tool)
    {
        Assert.False(ApprovalPolicy.AutoApproves(tool, Args(new { path = FreePath() })));
    }

    [Fact]
    public void AWriteWithoutAPathAsks()
    {
        Assert.False(ApprovalPolicy.AutoApproves("fs_write", Args(new { content = "hi", mode = "overwrite" })));
        Assert.False(ApprovalPolicy.AutoApproves("fs_write", Args(new { path = "", content = "hi", mode = "overwrite" })));
    }
}
