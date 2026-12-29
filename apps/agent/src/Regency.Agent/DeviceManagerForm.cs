using Regency.Agent.Core.Channel;

namespace Regency.Agent;

/// <summary>Everything the window shows, read at the moment it paints.</summary>
public sealed record DeviceManagerState(
    string Version,
    string ServerBase,
    string DeviceId,
    string AccountEmail,
    bool ChannelRunning,
    bool Connected,
    string StateText);

/// <summary>
/// The window behind the tray icon: what this machine is, whether it is talking to the server,
/// and the things a person actually does about it.
///
/// It reads a snapshot rather than holding state, so it can never show a machine as connected
/// after the connection has gone. Closing this window is not quitting the agent, and the note at
/// the bottom says so.
/// </summary>
public sealed class DeviceManagerForm : Form
{
    private readonly Func<DeviceManagerState> _snapshot;
    private readonly Action _start;
    private readonly Action _stop;
    private readonly System.Windows.Forms.Timer _refresh = new();

    private readonly Label _agentValue = new();
    private readonly Label _serverValue = new();
    private readonly Label _deviceValue = new();
    private readonly Label _accountValue = new();
    private readonly Button _startButton = new();
    private readonly Button _stopButton = new();

    public DeviceManagerForm(
        Func<DeviceManagerState> snapshot,
        Action start,
        Action stop,
        Action openDashboard)
    {
        _snapshot = snapshot;
        _start = start;
        _stop = stop;

        Text = "Regency | Device manager";
        FormBorderStyle = FormBorderStyle.FixedDialog;
        StartPosition = FormStartPosition.CenterScreen;
        MaximizeBox = false;
        MinimizeBox = false;
        Width = 560;
        Height = 366;

        var rows = new FlowLayoutPanel
        {
            Dock = DockStyle.Top,
            FlowDirection = FlowDirection.TopDown,
            WrapContents = false,
            AutoSize = false,
            Height = 168,
            Padding = new Padding(20, 16, 20, 8),
        };

        var heading = new Label
        {
            Text = "Regency",
            Font = new Font(Font.FontFamily, 16f, FontStyle.Bold),
            AutoSize = true,
            Margin = new Padding(0, 0, 0, 12),
        };
        rows.Controls.Add(heading);

        AddRow(rows, "Agent", _agentValue);
        AddRow(rows, "Server", _serverValue);
        AddRow(rows, "Device ID", _deviceValue);
        AddRow(rows, "Account", _accountValue);

        var buttons = new TableLayoutPanel
        {
            Dock = DockStyle.Bottom,
            ColumnCount = 3,
            RowCount = 2,
            Height = 108,
            Padding = new Padding(20, 8, 20, 8),
        };
        for (var column = 0; column < 3; column += 1)
        {
            buttons.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100f / 3f));
        }
        for (var row = 0; row < 2; row += 1)
        {
            buttons.RowStyles.Add(new RowStyle(SizeType.Percent, 50f));
        }

        _startButton.Text = "Start agent";
        _startButton.Dock = DockStyle.Fill;
        _startButton.Click += (_, _) =>
        {
            _start();
            Render();
        };

        _stopButton.Text = "Stop agent";
        _stopButton.Dock = DockStyle.Fill;
        _stopButton.Click += (_, _) =>
        {
            _stop();
            Render();
        };

        var dashboardButton = new Button { Text = "Open dashboard", Dock = DockStyle.Fill };
        dashboardButton.Click += (_, _) => openDashboard();

        var refreshButton = new Button { Text = "Refresh", Dock = DockStyle.Fill };
        refreshButton.Click += (_, _) => Render();

        var closeButton = new Button { Text = "Close to tray", Dock = DockStyle.Fill };
        closeButton.Click += (_, _) => Hide();

        buttons.Controls.Add(_startButton, 0, 0);
        buttons.Controls.Add(_stopButton, 1, 0);
        buttons.Controls.Add(dashboardButton, 2, 0);
        buttons.Controls.Add(refreshButton, 0, 1);
        buttons.Controls.Add(closeButton, 1, 1);

        var note = new Label
        {
            Dock = DockStyle.Bottom,
            Height = 44,
            Padding = new Padding(20, 0, 20, 8),
            Text = "Closing this window leaves the agent running in the notification area.",
        };

        Controls.Add(rows);
        Controls.Add(buttons);
        Controls.Add(note);

        // The tray's state changes on a background task, so the window reads it on a timer rather
        // than being pushed at from a thread that must not touch controls.
        _refresh.Interval = 2000;
        _refresh.Tick += (_, _) => Render();
    }

    private static void AddRow(FlowLayoutPanel parent, string label, Label value)
    {
        var row = new FlowLayoutPanel
        {
            FlowDirection = FlowDirection.LeftToRight,
            WrapContents = false,
            AutoSize = true,
            Margin = new Padding(0, 2, 0, 2),
        };
        row.Controls.Add(new Label
        {
            Text = label,
            Width = 90,
            AutoSize = false,
            ForeColor = SystemColors.GrayText,
        });
        value.AutoSize = true;
        row.Controls.Add(value);
        parent.Controls.Add(row);
    }

    private void Render()
    {
        var state = _snapshot();

        _agentValue.Text = state.ChannelRunning ? "RUNNING" : "STOPPED";
        _agentValue.ForeColor = state.ChannelRunning ? Color.ForestGreen : SystemColors.GrayText;

        _serverValue.Text = state.StateText;
        _serverValue.ForeColor = state.Connected ? Color.ForestGreen : Color.Firebrick;

        _deviceValue.Text = string.IsNullOrEmpty(state.DeviceId) ? "not linked yet" : state.DeviceId;
        _accountValue.Text = string.IsNullOrEmpty(state.AccountEmail) ? "no account linked" : state.AccountEmail;

        Text = $"Regency | Device manager - agent {state.Version}";

        // Nothing to start until the machine has a device, and nothing to stop when it has none.
        _startButton.Enabled = !state.ChannelRunning && !string.IsNullOrEmpty(state.DeviceId);
        _stopButton.Enabled = state.ChannelRunning;
    }

    protected override void OnShown(EventArgs e)
    {
        base.OnShown(e);
        Render();
        _refresh.Start();
    }

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        // The X is "put it away", not "stop the agent": a person closing a status window does not
        // mean to take the machine offline.
        if (e.CloseReason == CloseReason.UserClosing)
        {
            e.Cancel = true;
            Hide();
            return;
        }
        base.OnFormClosing(e);
    }

    protected override void OnFormClosed(FormClosedEventArgs e)
    {
        _refresh.Stop();
        _refresh.Dispose();
        base.OnFormClosed(e);
    }
}
