extern alias service;

using service::Regency.PrivilegedService;
using Xunit;

namespace Regency.Agent.Tests;

public class PeerAndShellTargetTests
{
    [Theory]
    [InlineData(@"C:\Program Files\Regency\Regency.Agent.exe", @"C:\Program Files\Regency\Regency.Agent.exe", true)]
    [InlineData(@"c:\program files\regency\regency.agent.exe", @"C:\Program Files\Regency\Regency.Agent.exe", true)]
    [InlineData(@"C:\Windows\System32\cmd.exe", @"C:\Program Files\Regency\Regency.Agent.exe", false)]
    [InlineData(null, @"C:\Program Files\Regency\Regency.Agent.exe", false)]
    [InlineData(@"C:\Program Files\Regency\Regency.Agent.exe", null, false)]
    [InlineData("", @"C:\Program Files\Regency\Regency.Agent.exe", false)]
    public void OnlyTheRecordedAgentImageIsAPeer(string? image, string? recorded, bool allowed) =>
        Assert.Equal(allowed, PeerImage.Allowed(image, recorded));

    [Fact]
    public void AnUnreadablePeerIsRefused()
    {
        Assert.Null(PeerImage.Resolve(0));
        Assert.False(PeerImage.Allowed(PeerImage.Resolve(0), @"C:\Program Files\Regency\Regency.Agent.exe"));
    }

    [Theory]
    [InlineData("native_interactive", @"C:\Windows\System32\cmd.exe")]
    [InlineData("native_interactive", @"C:\Windows\System32\powershell.exe")]
    [InlineData("process_start", @"C:\Windows\System32\mshta.exe")]
    [InlineData("process_start", @"C:\Windows\System32\rundll32.exe")]
    [InlineData("process_start", @"C:\Windows\System32\wsl.exe")]
    public void ShellTargetsAreNeverApproved(string action, string target)
    {
        var approved = new ApprovedActions([$"{action}:{target}"]);
        Assert.False(approved.Allows(action, target));
        Assert.True(ApprovedActions.ShellTarget(action, target));
    }

    [Fact]
    public void AShellEntryDoesNotRemoveTheOthers()
    {
        var approved = new ApprovedActions([
            @"native_interactive:C:\Windows\System32\cmd.exe",
            @"process_start:C:\Windows\System32\notepad.exe"]);
        Assert.False(approved.Allows("native_interactive", @"C:\Windows\System32\cmd.exe"));
        Assert.True(approved.Allows("process_start", @"C:\Windows\System32\notepad.exe"));
    }
}
