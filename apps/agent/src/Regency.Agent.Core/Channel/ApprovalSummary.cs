using System.Text;
using System.Text.Json;

namespace Regency.Agent.Core.Channel;

/// <summary>
/// One call, said in the words a person can judge at a glance.
///
/// The window used to show the arguments as raw JSON and nothing else. For a command that is not
/// enough: <c>program</c> and <c>args</c> as two JSON fields is not the line that is about to run,
/// and the plan asks for that line literally. The JSON still follows, because a summary that hides
/// a field is how somebody approves a path they did not mean.
/// </summary>
public static class ApprovalSummary
{
    /// <summary>The one line that matters, or an empty string when the tool has no shape here.</summary>
    public static string Headline(string tool, JsonElement args)
    {
        if (args.ValueKind != JsonValueKind.Object)
        {
            return string.Empty;
        }

        return tool switch
        {
            "run_command" => CommandLine(args),
            "fs_write" => Write(args),
            "fs_delete" => Delete(args),
            "fs_move" when Text(args, "path") is { } from && Text(args, "destination") is { } to => $"Move {from} to {to}",
            _ => string.Empty,
        };
    }

    /// <summary>The headline, then the arguments as they arrived.</summary>
    public static string Describe(string tool, JsonElement args)
    {
        var builder = new StringBuilder();

        var headline = Headline(tool, args);
        if (headline.Length > 0)
        {
            builder.Append(headline);
            builder.Append(Environment.NewLine);
            builder.Append(Environment.NewLine);
        }

        builder.Append(AsJson(args));
        return builder.ToString();
    }

    private static string CommandLine(JsonElement args)
    {
        var program = Text(args, "program");
        if (program is null)
        {
            return string.Empty;
        }

        var parts = new List<string> { Quote(program) };

        if (args.TryGetProperty("args", out var list) && list.ValueKind == JsonValueKind.Array)
        {
            foreach (var item in list.EnumerateArray())
            {
                if (item.ValueKind == JsonValueKind.String)
                {
                    parts.Add(Quote(item.GetString() ?? string.Empty));
                }
            }
        }

        var line = string.Join(" ", parts);
        var cwd = Text(args, "cwd");

        return cwd is null ? line : line + "    (in " + cwd + ")";
    }

    private static string Write(JsonElement args)
    {
        var path = Text(args, "path");
        if (path is null)
        {
            return string.Empty;
        }

        var mode = Text(args, "mode") ?? "create";
        var verb = mode.ToLowerInvariant() switch
        {
            "overwrite" => "Replace",
            "append" => "Append to",
            _ => "Create",
        };

        var size = string.Empty;
        if (args.TryGetProperty("content", out var content) && content.ValueKind == JsonValueKind.String)
        {
            size = "    (" + (content.GetString() ?? string.Empty).Length + " characters)";
        }

        return verb + " " + path + size;
    }

    private static string Delete(JsonElement args)
    {
        var path = Text(args, "path");
        if (path is null)
        {
            return string.Empty;
        }

        var recursive = args.TryGetProperty("recursive", out var flag)
            && flag.ValueKind == JsonValueKind.True;

        return recursive ? "Delete " + path + " and everything inside it" : "Delete " + path;
    }

    private static string? Text(JsonElement args, string name)
    {
        if (args.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String)
        {
            var text = value.GetString();
            return string.IsNullOrEmpty(text) ? null : text;
        }

        return null;
    }

    /// <summary>
    /// An argument with a space or a quote is wrapped and its quotes are escaped, so the line reads
    /// the way it would be typed. This is for a person to judge, not a string that is parsed again:
    /// the command runs from the argument list, never from this text.
    /// </summary>
    private static string Quote(string value)
    {
        if (value.Length > 0 && value.All(c => !char.IsWhiteSpace(c) && c != '"'))
        {
            return value;
        }

        return "\"" + value.Replace("\"", "\\\"") + "\"";
    }

    private static string AsJson(JsonElement args)
    {
        if (args.ValueKind == JsonValueKind.Undefined)
        {
            return "(no arguments)";
        }

        try
        {
            return JsonSerializer.Serialize(args, new JsonSerializerOptions { WriteIndented = true });
        }
        catch (Exception)
        {
            return args.ToString();
        }
    }
}
