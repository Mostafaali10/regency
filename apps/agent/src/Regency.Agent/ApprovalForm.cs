using System.Text.Json;
using Regency.Agent.Core.Channel;

namespace Regency.Agent;

/// <summary>
/// The window that asks the person at this machine to allow one call.
///
/// It is deliberately not a yes/no box with a timer alone: it names the tool and the arguments, so
/// "allow" is a decision about something specific rather than a reflex. The countdown is the
/// device's own window (25 seconds, set by the channel); when it runs out the answer is no, because a window nobody answered
/// is not consent.
/// </summary>
public sealed class ApprovalForm : Form
{
    private readonly System.Windows.Forms.Timer _countdown = new();
    private readonly TaskCompletionSource<bool> _decision = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly Label _tool = new();
    private readonly TextBox _details = new();
    private readonly Label _status = new();
    private int _secondsLeft;

    public ApprovalForm()
    {
        Text = "Regency - allow this action?";
        FormBorderStyle = FormBorderStyle.FixedDialog;
        StartPosition = FormStartPosition.CenterScreen;
        MaximizeBox = false;
        MinimizeBox = false;
        Width = 520;
        Height = 300;
        TopMost = true;

        _tool.Dock = DockStyle.Top;
        _tool.Height = 48;
        _tool.Padding = new Padding(16);
        _tool.Font = new Font(Font.FontFamily, 11F, FontStyle.Bold);

        _details.Dock = DockStyle.Fill;
        _details.Multiline = true;
        _details.ReadOnly = true;
        _details.ScrollBars = ScrollBars.Vertical;
        _details.Font = new Font(FontFamily.GenericMonospace, 9F);

        _status.Dock = DockStyle.Bottom;
        _status.Height = 32;
        _status.Padding = new Padding(16, 6, 16, 6);

        var allow = new Button { Text = "Allow once", Width = 140, Height = 34 };
        var deny = new Button { Text = "Deny", Width = 110, Height = 34 };

        // The window is shown with Show(), not ShowDialog(), so DialogResult on a button does
        // nothing at all. Without these handlers "Allow once" closed nothing and answered nothing:
        // the only paths that ever set the decision were the countdown and the close, so every
        // approval ended as a no. The answer is set before Close(), so the default in OnFormClosed
        // cannot overwrite it.
        allow.Click += (_, _) =>
        {
            _decision.TrySetResult(true);
            Close();
        };
        deny.Click += (_, _) =>
        {
            _decision.TrySetResult(false);
            Close();
        };

        var buttons = new FlowLayoutPanel
        {
            Dock = DockStyle.Bottom,
            FlowDirection = FlowDirection.RightToLeft,
            Height = 52,
            Padding = new Padding(12),
        };
        buttons.Controls.Add(deny);
        buttons.Controls.Add(allow);

        Controls.Add(_details);
        Controls.Add(_status);
        Controls.Add(buttons);
        Controls.Add(_tool);

        AcceptButton = allow;
        CancelButton = deny;

        _countdown.Interval = 1000;
        _countdown.Tick += (_, _) =>
        {
            _secondsLeft -= 1;
            _status.Text = $"Closes in {_secondsLeft}s. Nothing has run yet.";

            if (_secondsLeft <= 0)
            {
                _decision.TrySetResult(false);
                Close();
            }
        };
    }

    /// <summary>Show the prompt and wait for an answer. False when denied or the window closes.</summary>
    public Task<bool> AskAsync(ApprovalPrompt prompt)
    {
        _tool.Text = $"Allow: {prompt.Tool}";
        _details.Text = Describe(prompt.Args);
        _secondsLeft = (int)prompt.Window.TotalSeconds;
        _status.Text = $"Closes in {_secondsLeft}s. Nothing has run yet.";

        _countdown.Start();

        Shown += (_, _) =>
        {
            BringToFront();
            Activate();
        };

        return _decision.Task;
    }

    /// <summary>
    /// The arguments as a person can judge them. JSON is shown as-is on purpose: a summary that
    /// hides the interesting field is how someone approves a path they did not mean.
    /// </summary>
    private static string Describe(JsonElement args)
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

    protected override void OnFormClosed(FormClosedEventArgs e)
    {
        _countdown.Stop();
        // Closing without answering is a no, exactly like the timer running out.
        _decision.TrySetResult(false);
        base.OnFormClosed(e);
    }
}
