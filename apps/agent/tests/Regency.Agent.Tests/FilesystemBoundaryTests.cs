using System.Diagnostics;
using Regency.Agent.Core.Tools;
using Xunit;

namespace Regency.Agent.Tests;

public sealed class FilesystemBoundaryTests : IDisposable
{
    private readonly string _base = Directory.CreateTempSubdirectory("regency-boundary-").FullName;
    private readonly string _root;
    private readonly FsTools _fs;

    public FilesystemBoundaryTests()
    {
        _root = Directory.CreateDirectory(Path.Combine(_base, "allowed")).FullName;
        _fs = new FsTools(new[] { _root });
    }

    public void Dispose()
    {
        var jump = Path.Combine(_root, "jump");
        if (Directory.Exists(jump)) Directory.Delete(jump);
        Directory.Delete(_base, true);
    }

    private void MakeLink(string kind, string link, string target)
    {
        // Only test-owned relative names reach the shell.
        using var process = Process.Start(new ProcessStartInfo("cmd.exe", $"/d /c mklink /{kind} {link} {target}")
        {
            WorkingDirectory = _base, UseShellExecute = false, CreateNoWindow = true,
        })!;
        Assert.True(process.WaitForExit(5000));
        Assert.Equal(0, process.ExitCode);
    }

    [Fact]
    public async Task D08_ConcurrentRenameCannotReplaceVerifiedDirectoryOrAncestor()
    {
        var directory = Directory.CreateDirectory(Path.Combine(_root, "parent", "leaf")).FullName;
        var parent = Path.GetDirectoryName(directory)!;
        using var pins = _fs.PinDirectory(directory);
        Assert.NotNull(pins);
        foreach (var path in new[] { directory, parent, _root })
        {
            var failure = await Record.ExceptionAsync(() => Task.Run(() => Directory.Move(path, path + "-moved")));
            Assert.True(failure is IOException or UnauthorizedAccessException, "Rename must be blocked while pinned");
            Assert.True(Directory.Exists(directory));
        }
        pins.Dispose();
        Directory.Move(parent, parent + "-moved");
    }

    [Fact]
    public async Task D07_HardLinkCannotBeReadCopiedOrReplaced()
    {
        var source = Path.Combine(_base, "outside.txt");
        File.WriteAllText(source, "private");
        MakeLink("H", @"allowed\alias.txt", "outside.txt");
        var alias = Path.Combine(_root, "alias.txt");
        Assert.Equal("E_PATH_DENIED", (await _fs.WriteAsync(alias, "x", "append", false)).ErrorCode);
        Assert.Equal("E_PATH_DENIED", (await _fs.ReadAsync(alias)).ErrorCode);
        Assert.Equal("E_PATH_DENIED", (await _fs.ReadBytesAsync(alias, 1, 0)).ErrorCode);
        Assert.Empty(new SearchTools(_fs).Search(_root, "private", "content", 10).Hits);
        Assert.Equal("E_PATH_DENIED", (await _fs.WriteAsync(alias, "x", "overwrite", false)).ErrorCode);
        Assert.Equal("private", File.ReadAllText(source));
        Assert.Equal("private", File.ReadAllText(alias));
    }

    [Theory]
    [InlineData("outside")]
    [InlineData(@"allowed\inside")]
    public async Task D07_JunctionDescendantsAreDeniedEvenInsideRoots(string target)
    {
        var folder = Directory.CreateDirectory(Path.Combine(_base, target)).FullName;
        File.WriteAllText(Path.Combine(folder, "original.txt"), "unchanged");
        MakeLink("J", @"allowed\jump", target);
        var jump = Path.Combine(_root, "jump");
        var path = Path.Combine(jump, "original.txt");
        Assert.Equal("E_PATH_DENIED", (await _fs.WriteAsync(path, "x", "append", false)).ErrorCode);
        Assert.Equal("E_PATH_DENIED", (await _fs.WriteAsync(Path.Combine(jump, "sub", "new.txt"), "x", "create", true)).ErrorCode);
        Assert.False(Directory.Exists(Path.Combine(folder, "sub")));
        Assert.Equal("E_PATH_DENIED", new SearchTools(_fs).Search(jump, "original", "name", 10).ErrorCode);
        Assert.Equal("unchanged", File.ReadAllText(Path.Combine(folder, "original.txt")));
    }
}
