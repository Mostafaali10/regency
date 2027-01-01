using Xunit;
using Regency.Agent.Core.Tools;

namespace Regency.Agent.Tests;

/// <summary>
/// The delete that has to cross a volume.
///
/// The quarantine folder lives under the profile on C: while a person's files may live on another
/// drive, and a move cannot cross volumes: it threw, and the caller was told the folder was not
/// empty, which had nothing to do with what happened. The delete now copies and then removes, so
/// the file is still recoverable from quarantine and the original is still gone.
///
/// This only runs where a second writable volume exists; on a machine with one drive there is
/// nothing to prove and the test returns without asserting anything false.
/// </summary>
public sealed class CrossVolumeDeleteTests
{
    private static string? AnotherVolume()
    {
        var here = Path.GetPathRoot(Path.GetTempPath());

        foreach (var drive in DriveInfo.GetDrives())
        {
            if (!drive.IsReady || drive.DriveType != DriveType.Fixed)
            {
                continue;
            }

            if (string.Equals(drive.RootDirectory.FullName, here, StringComparison.OrdinalIgnoreCase))
            {
                continue;
            }

            try
            {
                var basePath = string.Equals(drive.Name, Path.GetPathRoot(AppContext.BaseDirectory), StringComparison.OrdinalIgnoreCase)
                    ? AppContext.BaseDirectory
                    : drive.RootDirectory.FullName;
                var probe = Path.Combine(basePath, $"regency-probe-{Guid.NewGuid():N}");
                Directory.CreateDirectory(probe);
                Directory.Delete(probe);
                return basePath;
            }
            catch (IOException)
            {
            }
            catch (UnauthorizedAccessException)
            {
            }
        }

        return null;
    }

    [Fact]
    public void AFileIsQuarantinedOnAnotherVolumeWithoutBeingLost()
    {
        var other = AnotherVolume();
        if (other is null)
        {
            return;
        }

        var sourceRoot = Path.Combine(Path.GetTempPath(), $"regency-crossvol-{Guid.NewGuid():N}");
        var quarantine = Path.Combine(other, $"regency-quarantine-{Guid.NewGuid():N}");

        try
        {
            Directory.CreateDirectory(sourceRoot);
            var file = Path.Combine(sourceRoot, "note.txt");
            File.WriteAllText(file, "keep me");

            var fs = new FsTools(new[] { sourceRoot });
            var result = fs.Delete(file, recursive: false, quarantine, CancellationToken.None);

            Assert.True(result.Ok, result.ErrorCode);
            Assert.False(File.Exists(file));
            Assert.NotNull(result.Quarantined);
            Assert.True(File.Exists(result.Quarantined));
            Assert.Equal("keep me", File.ReadAllText(result.Quarantined!));
        }
        finally
        {
            try
            {
                Directory.Delete(sourceRoot, recursive: true);
            }
            catch (IOException)
            {
            }

            try
            {
                if (Directory.Exists(quarantine))
                {
                    Directory.Delete(quarantine, recursive: true);
                }
            }
            catch (IOException)
            {
            }
        }
    }

    [Fact]
    public void ADirectoryIsQuarantinedOnAnotherVolumeWithItsTree()
    {
        var other = AnotherVolume();
        if (other is null)
        {
            return;
        }

        var sourceRoot = Path.Combine(Path.GetTempPath(), $"regency-crossvol-dir-{Guid.NewGuid():N}");
        var quarantine = Path.Combine(other, $"regency-quarantine-dir-{Guid.NewGuid():N}");

        try
        {
            // A configured root is refused on purpose, so the tree under test lives one level in.
            var tree = Path.Combine(sourceRoot, "tree");
            var inner = Path.Combine(tree, "inner");
            Directory.CreateDirectory(inner);
            File.WriteAllText(Path.Combine(inner, "a.txt"), "a");
            File.WriteAllText(Path.Combine(tree, "b.txt"), "b");

            var fs = new FsTools(new[] { sourceRoot });
            var result = fs.Delete(tree, recursive: true, quarantine, CancellationToken.None);

            Assert.True(result.Ok, result.ErrorCode);
            Assert.False(Directory.Exists(tree));
            Assert.True(File.Exists(Path.Combine(result.Quarantined!, "b.txt")));
            Assert.True(File.Exists(Path.Combine(result.Quarantined!, "inner", "a.txt")));
        }
        finally
        {
            try
            {
                if (Directory.Exists(sourceRoot)) Directory.Delete(sourceRoot, recursive: true);
                if (Directory.Exists(quarantine)) Directory.Delete(quarantine, recursive: true);
            }
            catch (IOException)
            {
            }
        }
    }
}
