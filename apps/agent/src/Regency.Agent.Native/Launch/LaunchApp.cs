using System.Diagnostics;
using System.IO;
using System.Text.Json;

namespace Regency.Agent.Native;

public sealed partial class Desktop
{
    public Func<string, bool> AllowedPath { private get; init; } = _ => false;

    private object Launch(JsonElement args)
    {
        var file = Str(args, "file");
        if (string.IsNullOrWhiteSpace(file)) throw new DesktopError("E_BAD_ARGS");
        if (Path.IsPathFullyQualified(file))
        {
            if (!AllowedPath(file)) throw new DesktopError("E_PATH_DENIED");
        }
        else if (file != Path.GetFileName(file) || file.Contains(':') || !file.EndsWith(".exe", StringComparison.OrdinalIgnoreCase))
            throw new DesktopError("E_PATH_DENIED");
        using var process = Process.Start(new ProcessStartInfo(file, Str(args, "arguments") ?? "") { UseShellExecute = true });
        return new { pid = process?.Id };
    }
}
