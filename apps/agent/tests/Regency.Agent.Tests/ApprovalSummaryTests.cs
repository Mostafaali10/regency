using Xunit;
using System.Text.Json;
using Regency.Agent.Core.Channel;

namespace Regency.Agent.Tests;

/// <summary>
/// What the window says. The command line is the case the plan names: a person allowing a program
/// to run has to see the line that will run, not two JSON fields they have to assemble in their head.
/// </summary>
public sealed class ApprovalSummaryTests
{
    private static JsonElement Args(object shape) => JsonSerializer.SerializeToElement(shape);

    [Fact]
    public void ACommandIsShownAsTheLineThatWillRun()
    {
        var args = Args(new { program = @"C:\Windows\System32\cmd.exe", args = new[] { "/c", "dir C:\\" }, cwd = @"C:\work", timeout_s = 30 });

        Assert.Equal(
            "C:\\Windows\\System32\\cmd.exe /c \"dir C:\\\"    (in C:\\work)",
            ApprovalSummary.Headline("run_command", args));
    }

    [Fact]
    public void AnArgumentWithASpaceKeepsItsEdgesSoTheLineIsUnambiguous()
    {
        var args = Args(new { program = "notepad.exe", args = new[] { @"C:\Users\a\My Notes.txt" }, cwd = @"C:\" });

        Assert.Equal(
            "notepad.exe \"C:\\Users\\a\\My Notes.txt\"    (in C:\\)",
            ApprovalSummary.Headline("run_command", args));
    }

    [Fact]
    public void AWriteSaysWhatItWillDoToWhichFile()
    {
        Assert.Equal(
            "Create C:\\x\\new.txt    (2 characters)",
            ApprovalSummary.Headline("fs_write", Args(new { path = @"C:\x\new.txt", content = "hi", mode = "create" })));

        Assert.Equal(
            "Replace C:\\x\\old.txt    (2 characters)",
            ApprovalSummary.Headline("fs_write", Args(new { path = @"C:\x\old.txt", content = "hi", mode = "overwrite" })));
    }

    [Fact]
    public void ADeleteSaysWhenItTakesTheFolderWithIt()
    {
        Assert.Equal("Delete C:\\x\\a.txt", ApprovalSummary.Headline("fs_delete", Args(new { path = @"C:\x\a.txt" })));
        Assert.Equal(
            "Delete C:\\x\\dir and everything inside it",
            ApprovalSummary.Headline("fs_delete", Args(new { path = @"C:\x\dir", recursive = true })));
    }

    [Fact]
    public void TheArgumentsStillFollowTheHeadline()
    {
        var described = ApprovalSummary.Describe("run_command", Args(new { program = "whoami.exe", args = new string[0], cwd = @"C:\" }));

        Assert.StartsWith("whoami.exe", described);
        Assert.Contains("\"program\": \"whoami.exe\"", described);
    }

    [Fact]
    public void AToolWithNoShapeOfItsOwnStillShowsItsArguments()
    {
        var described = ApprovalSummary.Describe("something_else", Args(new { a = 1 }));

        Assert.DoesNotContain("something_else", described);
        Assert.Contains("\"a\": 1", described);
    }

    /// <summary>
    /// Not an assertion about this machine: it proves the probe answers at all. Whether a locked
    /// session actually reports false needs a locked machine, which is recorded in docs/status.md.
    /// </summary>
    [Fact]
    public void TheInteractiveSessionProbeAnswersWithoutThrowing()
    {
        _ = InteractiveSession.IsAvailable();
    }
}
