using System.Text;
using Regency.Agent.Core.Pairing;

namespace Regency.Agent;

/// <summary>
/// The pairing window: what the person sees while the machine joins their account.
///
/// Plan 4.8 is visible here. The email is displayed, not typed. The confirmation happens in this
/// window, on this machine, and nowhere else. Nothing is sent to the server until the person
/// clicks confirm.
/// </summary>
public sealed class PairingForm : Form
{
    private readonly Label _status = new();
    private readonly Label _account = new();
    private readonly Button _confirm = new();
    private readonly Button _cancel = new();
    private readonly TaskCompletionSource<bool> _decision = new(TaskCreationOptions.RunContinuationsAsynchronously);

    public PairingForm()
    {
        Text = "Regency - link this PC";
        FormBorderStyle = FormBorderStyle.FixedDialog;
        StartPosition = FormStartPosition.CenterScreen;
        MaximizeBox = false;
        MinimizeBox = false;
        Width = 520;
        Height = 260;
        TopMost = true;

        _status.Text = "Opening your browser to sign in...";
        _status.AutoSize = false;
        _status.Dock = DockStyle.Top;
        _status.Height = 70;
        _status.Padding = new Padding(16);

        _account.Text = string.Empty;
        _account.AutoSize = false;
        _account.Dock = DockStyle.Top;
        _account.Height = 60;
        _account.Padding = new Padding(16);
        _account.Font = new Font(Font, FontStyle.Bold);

        _confirm.Text = "Link this PC";
        _confirm.Enabled = false;
        _confirm.Width = 160;
        _confirm.Height = 34;
        _confirm.Click += (_, _) => _decision.TrySetResult(true);

        _cancel.Text = "Cancel";
        _cancel.Width = 120;
        _cancel.Height = 34;
        _cancel.Click += (_, _) => _decision.TrySetResult(false);

        var buttons = new FlowLayoutPanel
        {
            Dock = DockStyle.Bottom,
            FlowDirection = FlowDirection.RightToLeft,
            Height = 52,
            Padding = new Padding(12),
        };
        buttons.Controls.Add(_cancel);
        buttons.Controls.Add(_confirm);

        Controls.Add(_status);
        Controls.Add(_account);
        Controls.Add(buttons);
        CancelButton = _cancel;
    }

    /// <summary>Show the account and ask. Returns true only when the person clicked confirm.</summary>
    public Task<bool> AskAsync(string email)
    {
        // The PC has already introduced itself with its own public key by the time this shows;
        // what is still withheld is the link to the account. Saying "nothing is sent" was false.
        _status.Text = "This PC has registered its own key. Nothing is linked to the account below until you confirm.";
        _account.Text = email;
        _confirm.Enabled = true;
        _confirm.Focus();
        return _decision.Task;
    }

    public void SetStatus(string text) => _status.Text = text;

    public void Fail(string message)
    {
        _status.Text = message;
        _confirm.Enabled = false;
        _cancel.Text = "Close";
    }

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        // Closing the window without answering is a no.
        _decision.TrySetResult(false);
        base.OnFormClosing(e);
    }
}
