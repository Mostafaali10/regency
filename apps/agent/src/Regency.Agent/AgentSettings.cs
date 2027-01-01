using System.Text.Json;
using System.Text.Json.Serialization;

namespace Regency.Agent;

/// <summary>What this installation remembers between runs. Never a secret: the key is sealed separately.</summary>
public sealed class AgentSettings
{
    /// <summary>
    /// Where the control plane lives. The default is the product, not a developer's laptop: an
    /// agent that falls back to localhost starts a sign-in on a host the OAuth callback never
    /// returns to, and the person sees "sign-in state is invalid" with nothing they can fix.
    /// Development overrides this through install.ps1's -ServerBase.
    /// </summary>
    [JsonPropertyName("server_base")]
    public string ServerBase { get; set; } = "https://regencyx.me";

    /// <summary>
    /// Where the dashboard is served. Empty means the same host as the control plane, which is
    /// true of every real deployment: one origin serves the site and the API. A machine running
    /// the web app on its own port while testing is the one case that needs to say so.
    /// </summary>
    [JsonPropertyName("dashboard_base")]
    public string? DashboardBase { get; set; }

    [JsonPropertyName("device_id")]
    public string? DeviceId { get; set; }

    /// <summary>The account this machine is linked to. Shown in the tray, never used as a secret.</summary>
    [JsonPropertyName("account_email")]
    public string? AccountEmail { get; set; }

    [JsonPropertyName("device_name")]
    public string DeviceName { get; set; } = Environment.MachineName;

    [JsonPropertyName("heartbeat_seconds")]
    public int HeartbeatSeconds { get; set; } = 25;
}

/// <summary>
/// The settings file under %LOCALAPPDATA%\Regency.
///
/// It holds the server address and the device id, both of which the server already knows: losing
/// this file costs one pairing, not a secret.
/// </summary>
public sealed class AgentSettingsStore
{
    private const string FileName = "agent.json";

    public AgentSettingsStore(string directory)
    {
        Directory = directory;
        FilePath = Path.Combine(directory, FileName);
    }

    public string Directory { get; }

    public string FilePath { get; }

    public AgentSettings Load()
    {
        if (!File.Exists(FilePath))
        {
            return new AgentSettings();
        }
        try
        {
            var json = File.ReadAllText(FilePath);
            return JsonSerializer.Deserialize<AgentSettings>(json) ?? new AgentSettings();
        }
        catch (JsonException)
        {
            // A corrupt settings file is not worth a crash: pair again.
            return new AgentSettings();
        }
    }

    public void Save(AgentSettings settings)
    {
        System.IO.Directory.CreateDirectory(Directory);
        File.WriteAllText(FilePath, JsonSerializer.Serialize(settings, new JsonSerializerOptions { WriteIndented = true }));
    }
}
