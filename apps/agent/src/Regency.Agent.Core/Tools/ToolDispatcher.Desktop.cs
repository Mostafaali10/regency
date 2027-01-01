using System.Diagnostics;
using System.Text.Json;
using Regency.Agent.Native;

namespace Regency.Agent.Core.Tools;

public sealed partial class ToolDispatcher
{
    private readonly Desktop _desktop;
    internal Func<bool> DesktopAvailable { get; init; } = Channel.InteractiveSession.IsAvailable;

    private Task<ToolOutcome> DesktopCall(string name, JsonElement args, Stopwatch timer, CancellationToken ct)
    {
        if (!DesktopAvailable())
            return Task.FromResult(ToolOutcome.Failed("E_NO_INTERACTIVE_SESSION", "Desktop unavailable.", timer.ElapsedMilliseconds));
        var result = new TaskCompletionSource<ToolOutcome>(TaskCreationOptions.RunContinuationsAsynchronously);
        var thread = new Thread(() =>
        {
            try
            {
                ct.ThrowIfCancellationRequested();
                var value = ChangesTheMachine(name) ? _desktop.Act(name, args, DesktopAvailable, ct)
                    : _desktop.Observe(name, args, ct);
                if (JsonSerializer.SerializeToUtf8Bytes(value).Length > 3900000)
                    throw new DesktopError("E_RANGE_TOO_LARGE");
                result.SetResult(new ToolOutcome(true, value, null, null, timer.ElapsedMilliseconds));
            }
            catch (DesktopError error)
            {
                result.SetResult(ToolOutcome.Failed(error.Message, "Desktop operation unavailable.", timer.ElapsedMilliseconds));
            }
            catch (Exception error) { result.SetException(error); }
        }) { IsBackground = true };
        thread.SetApartmentState(name is "clipboard_get" or "clipboard_set" or "native_call" or "native_batch" or "desktop_batch"
            or "launch_app" ? ApartmentState.STA : ApartmentState.MTA);
        thread.Start();
        return result.Task;
    }
}
