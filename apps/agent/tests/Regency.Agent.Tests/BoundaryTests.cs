using Regency.Agent.Core.Tools;
using Xunit;

namespace Regency.Agent.Tests;

public class BoundaryTests
{
    [Fact]
    public void ADeleteCannotQuarantineARoot()
    {
        var root = Directory.CreateTempSubdirectory();
        var quarantine = Directory.CreateTempSubdirectory();
        try
        {
            File.WriteAllText(Path.Combine(root.FullName, "keep.txt"), "keep");
            var files = new FsTools([root.FullName]);
            var (ok, code, _) = files.Delete(root.FullName, true, quarantine.FullName);
            Assert.False(ok);
            Assert.Equal("E_PATH_DENIED", code);
            Assert.True(Directory.Exists(root.FullName));
            Assert.True(File.Exists(Path.Combine(root.FullName, "keep.txt")));
        }
        finally
        {
            root.Delete(true);
            quarantine.Delete(true);
        }
    }
}
