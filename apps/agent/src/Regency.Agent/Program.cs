using System.Diagnostics;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text.Json.Serialization;
using Regency.Agent.Core.Tools;
using Regency.Agent.Core.Updates;
using System.Runtime.Versioning;
using Regency.Agent.Core.Channel;
using Regency.Agent.Core.Identity;
using Regency.Agent.Core.Pairing;
using Regency.Agent.Journal;

namespace Regency.Agent;

/// <summary>
/// The agent's shell: a tray icon, a pairing window, and one outbound connection.
///
/// It runs as the signed-in user and never elevates. Nothing it does needs administrator rights;
/// the privileged broker is a separate, opt-in component and is not part of this path.
/// </summary>
[SupportedOSPlatform("windows")]
internal sealed class TrayContext : ApplicationContext
{
    private static readonly string AgentVersion = typeof(TrayContext).Assembly.GetName().Version!.ToString(3);
    private static readonly Icon AppIcon = LoadAppIcon();

    private readonly AgentSettingsStore _settingsStore;
    private readonly DeviceKeyStore _keyStore;
    private readonly NotifyIcon _tray;
    private readonly ToolStripMenuItem _statusItem = new("Not paired") { Enabled = false };
    private readonly ToolStripMenuItem _pairItem = new("Link this PC...");
    private readonly ToolStripMenuItem _startItem = new("Start agent");
    private readonly ToolStripMenuItem _stopItem = new("Stop agent");
    private readonly ActionJournal _journal;
    private readonly SynchronizationContext _ui;
    private AgentSettings _settings;
    private DeviceKey _key;
    private CancellationTokenSource? _channelCancellation;
    private Task? _channelTask;
    private bool _pairing;
    private bool _connected;
    private string _channelText = "not connected";
    private DeviceManagerForm? _manager;

    private static Icon LoadAppIcon()
    {
        using var stream = typeof(TrayContext).Assembly.GetManifestResourceStream("Regency.Agent.regency.ico");
        return stream is null ? SystemIcons.Shield : new Icon(stream);
    }

    public TrayContext(AgentSettingsStore settingsStore, DeviceKeyStore keyStore)
    {
        _settingsStore = settingsStore;
        _keyStore = keyStore;
        _ui = SynchronizationContext.Current ?? new WindowsFormsSynchronizationContext();

        var hadSettings = File.Exists(_settingsStore.FilePath);
        _settings = _settingsStore.Load();
        _key = _keyStore.LoadOrCreate(out var created);
        if (!hadSettings)
        {
            // Write the file on first run so the server address is somewhere the person can see
            // and change, instead of only existing as a default in code.
            _settingsStore.Save(_settings);
        }

        // Fail closed: an action that was in flight when the last run stopped is marked failed
        // and never replayed.
        _journal = new ActionJournal(Path.Combine(_settingsStore.Directory, "journal"));

        _pairItem.Click += async (_, _) => await PairAsync().ConfigureAwait(true);

        _startItem.Click += (_, _) => StartChannel();
        _stopItem.Click += (_, _) => StopChannel();

        var menu = new ContextMenuStrip();
        menu.Items.Add(_statusItem);
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("Open dashboard", null, (_, _) => OpenDashboard());
        menu.Items.Add("Device manager...", null, (_, _) => ShowDeviceManager());
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add(_startItem);
        menu.Items.Add(_stopItem);
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("Update agent...", null, async (_, _) => await UpdateAgentAsync().ConfigureAwait(true));
        menu.Items.Add(_pairItem);
        menu.Items.Add("Open data folder", null, (_, _) => OpenDataFolder());
        menu.Items.Add("Quit", null, (_, _) => Quit());

        _tray = new NotifyIcon
        {
            Icon = AppIcon,
            Text = "Regency - starting",
            Visible = true,
            ContextMenuStrip = menu,
        };
        _tray.DoubleClick += (_, _) => ShowDeviceManager();

        if (created)
        {
            Notify("A new device key was created on this PC.");
        }

        if (string.IsNullOrEmpty(_settings.DeviceId))
        {
            SetStatus("Not linked to an account");
            Notify("Open the tray menu and choose \"Link this PC\".");
        }
        else
        {
            StartChannel();
        }
    }

    private async Task PairAsync()
    {
        if (_pairing)
        {
            return;
        }
        _pairing = true;
        _pairItem.Enabled = false;

        using var form = new PairingForm();
        form.Show();
        using var client = new PairingClient(new Uri(_settings.ServerBase), new HttpClient());

        try
        {
            using var cancellation = new CancellationTokenSource();
            form.FormClosed += (_, _) => cancellation.Cancel();

            // The dashboard hands the code out now: install, open the app, type eight characters.
            // No browser in the middle of an install.
            var pairCode = await form.AskForCodeAsync().ConfigureAwait(true);
            if (string.IsNullOrEmpty(pairCode))
            {
                return;
            }

            form.SetStatus("Checking which account this code belongs to...");
            var email = await client.IdentifyAsync(pairCode, null, cancellation.Token).ConfigureAwait(true);

            var confirmed = await form.AskAsync(email).ConfigureAwait(true);
            if (!confirmed)
            {
                return;
            }

            form.SetStatus("Linking...");
            var device = new DeviceDescription(
                _settings.DeviceName,
                Environment.MachineName,
                Environment.OSVersion.VersionString,
                System.Runtime.InteropServices.RuntimeInformation.OSArchitecture.ToString(),
                AgentVersion);

            var result = await client.ConfirmAsync(pairCode, null, _key, device, cancellation.Token).ConfigureAwait(true);

            _settings.DeviceId = result.DeviceId;
            _settings.AccountEmail = result.AccountEmail;
            _settingsStore.Save(_settings);

            // The window has done its job; leaving it open let a second click start the whole
            // flow again and create a duplicate device on the account.
            form.Close();

            if (string.Equals(result.Status, "pending", StringComparison.Ordinal))
            {
                SetStatus("Waiting for approval in the dashboard");
                Notify("Approve this PC in the dashboard to finish linking.");

                // The machine has to keep asking. Without this it sat there saying it was waiting
                // while nothing was listening for the approval that finally arrived.
                StartChannel();
            }
            else
            {
                StartChannel();
            }
        }
        catch (PairingException error)
        {
            form.Fail(error.Message);
            Notify(error.Message);
        }
        catch (OperationCanceledException)
        {
            // The person closed the window.
        }
        finally
        {
            _pairing = false;
            _pairItem.Enabled = true;
        }
    }

    private void StartChannel()
    {
        if (string.IsNullOrEmpty(_settings.DeviceId))
        {
            return;
        }

        _channelCancellation?.Cancel();
        _channelCancellation?.Dispose();
        _channelCancellation = new CancellationTokenSource();
        _startItem.Enabled = false;
        _stopItem.Enabled = true;

        var endpoint = new Uri(new Uri(_settings.ServerBase), "/agent-ws");

        // The roots the device will read from. The server may narrow this list per request; it
        // can never widen it (D6), and the check runs here, on the machine, not there.
        // Deliberately not the whole user profile: that directory holds AppData, browser profiles
        // and every application's config, and fs_read needs no approval, so a compromised server
        // could ask for any of it. These three folders are what a person expects an assistant to
        // see; anything else is a deliberate addition, not a default.
        var roots = new[]
        {
            Environment.GetFolderPath(Environment.SpecialFolder.Desktop),
            Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Downloads"),
        }.Where(path => !string.IsNullOrWhiteSpace(path)).Distinct(StringComparer.OrdinalIgnoreCase);

        var documents = Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments);
        var workspace = string.IsNullOrWhiteSpace(documents) ? null : Path.Combine(documents, "Regency Data");
        var dispatcher = new ToolDispatcher(new FsTools(roots, workspace), _journal, agentVersion: AgentVersion);

        var client = new AgentChannelClient(
            endpoint,
            _settings.DeviceId,
            _key,
            AgentVersion,
            TimeSpan.FromSeconds(Math.Max(5, _settings.HeartbeatSeconds)),
            OnChannelState,
            dispatcher,
            AskForApproval,
            Regency.Agent.Core.Channel.InteractiveSession.IsAvailable);

        var token = _channelCancellation.Token;
        _channelTask = Task.Run(async () =>
        {
            await client.RunAsync(token).ConfigureAwait(false);
            await client.DisposeAsync().ConfigureAwait(false);
        }, CancellationToken.None);
    }

    /// <summary>
    /// Shows the approval window for one call. The channel calls this from a background task, so
    /// the window is created on the UI thread and the answer comes back as a task.
    /// </summary>
    private Task<bool> AskForApproval(Regency.Agent.Core.Channel.ApprovalPrompt prompt)
    {
        var answer = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);

        _ui.Post(
            _ =>
            {
                // ShowDialog, not Show: the dialog runs its own message loop on this thread, so the
                // window paints and takes a click while the answer is still outstanding. A modeless
                // Show() here produced a blank window the shell reported as "not responding", and
                // the call it was asking about timed out unanswered.
                using var form = new ApprovalForm();
                form.Populate(prompt);

                // A caller that gives up must not leave the window standing: the person would be
                // answering a question nobody is waiting for any more.
                // Force handle creation before registering. Otherwise a cancellation
                // between registration and ShowDialog can miss the window entirely.
                _ = form.Handle;
                if (prompt.Cancellation.CanBeCanceled)
                {
                    prompt.Cancellation.Register(() =>
                    {
                        try
                        {
                            form.BeginInvoke(new Action(() =>
                            {
                                if (!form.IsDisposed)
                                {
                                    form.Close();
                                }
                            }));
                        }
                        catch (ObjectDisposedException)
                        {
                            // The person already answered; nothing is waiting for this window.
                        }
                        catch (InvalidOperationException)
                        {
                            // The handle is gone for the same reason.
                        }
                    });
                }

                if (prompt.Cancellation.IsCancellationRequested)
                {
                    answer.TrySetResult(false);
                    return;
                }
                var result = form.ShowDialog();
                answer.TrySetResult(result == DialogResult.OK);
            },
            null);

        return answer.Task;
    }

    private void OnChannelState(ChannelState state, string text) =>
        _ui.Post(
            _ =>
            {
                var connected = state == ChannelState.Connected;
                _connected = connected;
                _channelText = text;
                SetStatus(
                    connected && !string.IsNullOrEmpty(_settings.AccountEmail)
                        ? $"Connected - {_settings.AccountEmail}"
                        : text);

                // While the machine is talking to the server there is nothing to link, and an
                // enabled "Link this PC" invites a second sign-in for no reason. The option comes
                // back when the connection is down, which is when re-linking can actually help.
                _pairItem.Enabled = !connected;
                _startItem.Enabled = !ChannelRunning && !string.IsNullOrEmpty(_settings.DeviceId);
                _stopItem.Enabled = ChannelRunning;
            },
            null);

    /// <summary>
    /// Open the status window. A machine that has never been linked gets the pairing window
    /// instead, because a status window with nothing in it is a dead end.
    /// </summary>
    private void ShowDeviceManager()
    {
        if (string.IsNullOrEmpty(_settings.DeviceId))
        {
            _ = PairAsync();
            return;
        }

        _manager ??= new DeviceManagerForm(Snapshot, StartChannel, StopChannel, OpenDashboard);
        if (_manager.IsDisposed)
        {
            _manager = new DeviceManagerForm(Snapshot, StartChannel, StopChannel, OpenDashboard);
        }

        _manager.Show();
        if (_manager.WindowState == FormWindowState.Minimized)
        {
            _manager.WindowState = FormWindowState.Normal;
        }
        _manager.Activate();
    }

    private DeviceManagerState Snapshot() => new(
        AgentVersion,
        _settings.ServerBase,
        _settings.DeviceId ?? string.Empty,
        _settings.AccountEmail ?? string.Empty,
        ChannelRunning,
        _connected,
        _channelText);

    private bool ChannelRunning =>
        _channelCancellation is not null && !_channelCancellation.IsCancellationRequested;

    private void StopChannel()
    {
        _channelCancellation?.Cancel();
        _connected = false;
        _channelText = "stopped";
        _startItem.Enabled = !string.IsNullOrEmpty(_settings.DeviceId);
        _stopItem.Enabled = false;
        SetStatus("Agent stopped");
    }

    /// <summary>
    /// Check the signed manifest, and install what it points at when it is newer than this copy.
    ///
    /// The signature is the whole safety story: the key is compiled into this binary, so a server
    /// that has been taken over can refuse to hand out an update but cannot write one. A download
    /// that does not match the manifest's own hash is thrown away rather than run.
    /// </summary>
    private async Task UpdateAgentAsync()
    {
        try
        {
            using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(30) };
            using var response = await http
                .GetAsync(new Uri(new Uri(_settings.ServerBase), "/api/agent/update"))
                .ConfigureAwait(true);

            if (response.StatusCode == System.Net.HttpStatusCode.NotFound)
            {
                // Nothing has been published to this server yet, which is a normal state.
                Notify("No update has been published yet. Opening the download page.");
                OpenDownloadPage();
                return;
            }

            if (!response.IsSuccessStatusCode)
            {
                Notify("Could not check for updates. Try again later.");
                return;
            }

            var body = await response.Content.ReadFromJsonAsync<UpdateEnvelope>().ConfigureAwait(true);
            if (body?.Manifest is null || body.Signature is null)
            {
                Notify("The server sent no update. Nothing was installed.");
                return;
            }

            if (!ReleaseManifestVerifier.TryVerify(
                    body.Manifest,
                    body.Signature,
                    ReleaseManifestVerifier.ReleasePublicKey,
                    out var manifest)
                || manifest is null)
            {
                Notify("That update is not signed by Regency. Nothing was installed.");
                return;
            }

            if (!ReleaseManifestVerifier.IsNewer(manifest.Version, AgentVersion))
            {
                Notify($"This PC is on the latest version ({AgentVersion}).");
                return;
            }

            Notify($"Downloading version {manifest.Version}...");
            var bytes = await http.GetByteArrayAsync(manifest.Url).ConfigureAwait(true);
            var digest = Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();
            if (!string.Equals(digest, manifest.Sha256.ToLowerInvariant(), StringComparison.Ordinal))
            {
                Notify("The download did not match its manifest. Nothing was installed.");
                return;
            }

            var installer = Path.Combine(Path.GetTempPath(), $"RegencyAgent-{manifest.Version}-setup.exe");
            await File.WriteAllBytesAsync(installer, bytes).ConfigureAwait(true);

            // The installer stops this process itself, so nothing here has to race it.
            Process.Start(new ProcessStartInfo(installer)
            {
                UseShellExecute = true,
                Arguments = "/VERYSILENT /SUPPRESSMSGBOXES /NORESTART",
            });
            Notify($"Installing {manifest.Version}. The agent will come back on its own.");
        }
        catch (Exception error) when (error is HttpRequestException or TaskCanceledException or IOException or System.Text.Json.JsonException)
        {
            Notify("Could not check for updates. Try again later.");
        }
    }

    private void OpenDownloadPage()
    {
        try
        {
            Process.Start(new ProcessStartInfo(new Uri(new Uri(_settings.ServerBase), "/download").AbsoluteUri)
            {
                UseShellExecute = true,
            });
        }
        catch (Exception error) when (error is System.ComponentModel.Win32Exception or InvalidOperationException)
        {
            Notify("The download page could not be opened.");
        }
    }

    private sealed record UpdateEnvelope(
        [property: JsonPropertyName("manifest")] string? Manifest,
        [property: JsonPropertyName("signature")] string? Signature);
    private void OpenDashboard()
    {
        try
        {
            var dashboardBase = string.IsNullOrWhiteSpace(_settings.DashboardBase)
                ? _settings.ServerBase
                : _settings.DashboardBase;
            var url = new Uri(new Uri(dashboardBase), "/dashboard");
            Process.Start(new ProcessStartInfo(url.AbsoluteUri) { UseShellExecute = true });
        }
        catch (Exception error) when (error is System.ComponentModel.Win32Exception or InvalidOperationException or UriFormatException)
        {
            Notify("The dashboard could not be opened.");
        }
    }
    private void SetStatus(string text)
    {
        _statusItem.Text = text;
        // NotifyIcon.Text is capped at 63 characters by the shell.
        _tray.Text = text.Length > 60 ? text[..60] : text;
    }

    private void Notify(string message) => _tray.ShowBalloonTip(5000, "Regency", message, ToolTipIcon.Info);

    private void OpenDataFolder()
    {
        try
        {
            Process.Start(new ProcessStartInfo(_settingsStore.Directory) { UseShellExecute = true });
        }
        catch (Exception error) when (error is System.ComponentModel.Win32Exception or InvalidOperationException)
        {
            Notify("The folder could not be opened.");
        }
    }

    private void Quit()
    {
        _channelCancellation?.Cancel();
        try
        {
            _channelTask?.Wait(TimeSpan.FromSeconds(2));
        }
        catch (AggregateException)
        {
            // Shutting down anyway.
        }
        _tray.Visible = false;
        ExitThread();
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            _channelCancellation?.Cancel();
            _channelCancellation?.Dispose();
            _tray.Dispose();
        }
        base.Dispose(disposing);
    }
}

internal static class Program
{
    [STAThread]
    private static void Main()
    {
        ApplicationConfiguration.Initialize();

        // One agent per session. Two copies share a device key, both open a channel, and the server
        // keeps whichever connected last, so a duplicate makes the machine look like it keeps
        // dropping offline. A second copy says so and exits instead of fighting the first.
        using var singleInstance = new Mutex(initiallyOwned: true, @"Local\Regency.Agent", out var isFirstInstance);

        if (!isFirstInstance)
        {
            // Silent on purpose: the copy that won is already in the notification area, and a
            // dialog on a launch nobody asked for is one more window to close.
            return;
        }

        var dataDirectory = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "Regency");

        using var context = new TrayContext(new AgentSettingsStore(dataDirectory), new DeviceKeyStore(dataDirectory));
        Application.Run(context);
    }
}
