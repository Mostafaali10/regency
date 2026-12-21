using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Regency.Agent.Core.Tools;
using Regency.Agent.Journal;

namespace Regency.Agent;

/// <summary>Bound from the "Agent" section of appsettings.json.</summary>
public sealed class AgentOptions
{
    public string ServerUrl { get; set; } = "https://localhost:3001/agent-ws";

    /// <summary>Where the guarded-action journal lives. Under the user profile, never Program Files.</summary>
    public string JournalDirectory { get; set; } = string.Empty;

    /// <summary>Folders the agent may read and write. Empty means nothing is allowed.</summary>
    public string[] PathRoots { get; set; } = [];

    public int HeartbeatSeconds { get; set; } = 25;
}

public static class Program
{
    public static async Task<int> Main(string[] args)
    {
        var builder = Host.CreateApplicationBuilder(args);

        builder.Configuration.AddJsonFile("appsettings.json", optional: false, reloadOnChange: true);
        builder.Services.Configure<AgentOptions>(builder.Configuration.GetSection("Agent"));

        var host = builder.Build();

        var options = host.Services.GetRequiredService<IOptions<AgentOptions>>().Value;

        // Fail closed on start: an action that was in progress when the last run stopped is
        // marked Failed by the journal and is never replayed.
        var journal = new ActionJournal(options.JournalDirectory);
        var fs = new FsTools(options.PathRoots);
        var exec = new ExecTools(fs);

        _ = exec;

        host.Services.GetRequiredService<ILoggerFactory>().CreateLogger("Regency.Agent").LogInformation(
            "journal at {JournalDirectory}, {Recovered} interrupted action(s) marked failed, {RootCount} path root(s)",
            journal.DirectoryPath,
            journal.RecoveredInterrupted,
            fs.Roots.Count);

        // TODO(regency): start the tray icon and its menu (status, open journal, quit).
        // TODO(regency): connect the WebSocket client to AgentOptions.ServerUrl, run the nonce
        // challenge with the DPAPI-held Ed25519 key, then heartbeat and serve requests.
        // TODO(regency): show the local approval prompt for any call that needs one, and fail with
        // E_NO_INTERACTIVE_SESSION when the workstation is locked or nobody is signed in.

        await host.RunAsync();
        return 0;
    }
}
