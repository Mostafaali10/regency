using Regency.Agent.Core.Pairing;

namespace Regency.Agent;

/// <summary>
/// The pairing window: what the person sees while the machine joins their account.
///
/// The flow is the dashboard's now. The person presses Add a device there, reads eight characters
/// off the screen, and types them here. The account is then displayed, not typed, and the
/// confirmation still happens in this window on this machine: nothing is linked until the person
/// clicks the button.
/// </summary>
public sealed class PairingForm : Form
{
    private readonly Label _status = new();
    private readonly Label _account = new();
    private readonly Label _codeLabel = new();
    private readonly TextBox _code = new();
    private readonly Button _continue = new();
    private readonly FlowLayoutPanel _codeRow = new();
    private readonly Button _confirm = new();
    private readonly Button _cancel = new();
    private readonly TaskCompletionSource<bool> _decision = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private TaskCompletionSource<string?>? _codeEntry;

    public PairingForm()
    {
        Text = "Regency - link this PC";
        FormBorderStyle = FormBorderStyle.FixedDialog;
        StartPosition = FormStartPosition.CenterScreen;
        MaximizeBox = false;
        MinimizeBox = false;
        Width = 560;
        Height = 320;
        TopMost = true;

        _status.Text = "Getting ready...";
        _status.AutoSize = false;
        _status.Dock = DockStyle.Top;
        _status.Height = 70;
        _status.Padding = new Padding(16);

        _codeLabel.Text = "Code from the dashboard:";
        _codeLabel.AutoSize = true;
        _codeLabel.Padding = new Padding(0, 10, 10, 0);

        _code.Text = string.Empty;
        _code.Width = 150;
        _code.MaxLength = 12;
        _code.CharacterCasing = CharacterCasing.Upper;
        _code.Font = new Font("Consolas", 12f, FontStyle.Bold);
        _code.KeyDown += (_, e) =>
        {
            if (e.KeyCode == Keys.Enter)
            {
                e.SuppressKeyPress = true;
                SubmitCode();
            }
        };

        _continue.Text = "Continue";
        _continue.Width = 100;
        _continue.Height = 30;
        _continue.Click += (_, _) => SubmitCode();

        _codeRow.Dock = DockStyle.Top;
        _codeRow.Height = 56;
        _codeRow.Padding = new Padding(16, 6, 16, 6);
        _codeRow.FlowDirection = FlowDirection.LeftToRight;
        _codeRow.Visible = false;
        _codeRow.Controls.Add(_codeLabel);
        _codeRow.Controls.Add(_code);
        _codeRow.Controls.Add(_continue);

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
        _cancel.Click += (_, _) => Dismiss();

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
        Controls.Add(_codeRow);
        Controls.Add(_account);
        Controls.Add(buttons);
        CancelButton = _cancel;
    }

    /// <summary>Ask for the code the dashboard is showing. Null when the window was closed.</summary>
    public Task<string?> AskForCodeAsync()
    {
        _status.Text =
            "Open the dashboard, press Add a device, and type the code it shows. It works once and expires in ten minutes.";
        _account.Text = string.Empty;
        _code.Text = string.Empty;
        _codeRow.Visible = true;
        _continue.Enabled = true;
        _confirm.Enabled = false;
        _codeEntry = new TaskCompletionSource<string?>(TaskCreationOptions.RunContinuationsAsynchronously);
        _code.Focus();
        return _codeEntry.Task;
    }

    /// <summary>Show the account and ask. Returns true only when the person clicked confirm.</summary>
    public Task<bool> AskAsync(string email)
    {
        _codeRow.Visible = false;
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
        _codeRow.Visible = false;
        _confirm.Enabled = false;
        _cancel.Text = "Close";
    }

    private void SubmitCode()
    {
        var raw = _code.Text ?? string.Empty;
        var clean = string.Empty;
        foreach (var character in raw)
        {
            if (char.IsLetterOrDigit(character))
            {
                clean += char.ToUpperInvariant(character);
            }
        }

        // Eight characters, and the alphabet leaves out I, O, 0 and 1 so a code read off a screen
        // is not mistyped. Anything else is a typo or a paste of the wrong thing.
        if (clean.Length != 8)
        {
            _status.Text = "The code is eight characters, like ABCD-2345. Check it and try again.";
            return;
        }

        _continue.Enabled = false;
        _codeEntry?.TrySetResult(clean);
    }

    private void Dismiss()
    {
        _codeEntry?.TrySetResult(null);
        _decision.TrySetResult(false);
    }

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        // Closing the window without answering is a no.
        Dismiss();
        base.OnFormClosing(e);
    }
}
