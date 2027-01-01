using System.Diagnostics;
using System.Text.Json;
using Regency.Agent.Native;
using Regency.Agent.Journal;

namespace Regency.Agent.Core.Tools;

public sealed partial class ToolDispatcher
{
    private readonly BrowserSession _browser = new();

    private async Task<ToolOutcome> PhaseThree(string name, JsonElement args, string actionId, Stopwatch timer, CancellationToken ct)
    {
        ToolOutcome Fail(string code) => ToolOutcome.Failed(code, Describe(code), timer.ElapsedMilliseconds);
        var action = name == "computer" ? RequiredString(args, "action") : name switch
        {
            "computer_act" => "click", "computer_semantic_act" => "batch",
            _ => name.StartsWith("computer_", StringComparison.Ordinal) ? name[9..] : name,
        };
        var key = OptionalString(args, "idempotency_key");
        if (action is not ("operation_status" or "cancel") && key != null && key != actionId) return Fail("E_BAD_ARGS");
        if (OptionalBool(args, "requires_admin") == true && action != "plan") return Fail("E_SCOPE_DENIED");
        try
        {
            if (name.StartsWith("browser_", StringComparison.Ordinal) || name is "computer_browser_observe" or "computer_browser_act")
            {
                var value = await _browser.Run(name, args, ct);
                if (JsonSerializer.SerializeToUtf8Bytes(value).Length > ToolCatalogue.All[name].MaxPayloadBytes)
                    return Fail("E_RANGE_TOO_LARGE");
                return await Done(value, timer);
            }
            switch (action)
            {
                case "status": case "doctor": return await _handlers["computer_doctor"](args, actionId, timer, ct);
                case "list_windows": return await DesktopCall("list_windows", args, timer, ct);
                case "operation_status": case "cancel":
                    if (string.IsNullOrWhiteSpace(key) || key == actionId) return Fail("E_BAD_ARGS");
                    var state = _journal?.Query(key)?.State;
                    return await Done(new { state = state switch
                    {
                        JournalState.Done => "done", JournalState.Failed => "failed",
                        JournalState.InProgress => action == "cancel" ? "needs_review" : "running",
                        _ => "unknown",
                    } }, timer);
                case "release_inputs":
                    // SendInput always delivers paired key and pointer events. Never release physical user input.
                    return await Done(new { held = 0 }, timer);
                case "plan":
                    var kind = RequiredString(args, "kind");
                    bool Ready(string? route) => route switch
                    {
                        "desktop" => DesktopAvailable(), "browser" => _browser.Running,
                        "file_read" or "file_write" or "process_run" => true, _ => false,
                    };
                    if (!Ready(kind) && OptionalString(args, "alternate_kind") is { } other) kind = other;
                    return await Done(new { kind, available = Ready(kind) && OptionalBool(args, "requires_admin") != true }, timer);
                case "background_task":
                    if (RequiredString(args, "kind") == "file_read")
                        return await ReadAsync(JsonSerializer.SerializeToElement(new { path = RequiredString(args, "path") }), timer, ct);
                    if (RequiredString(args, "kind") != "process_run" || key != actionId) return Fail("E_BAD_ARGS");
                    return await ExecCommandAsync(JsonSerializer.SerializeToElement(new { command = RequiredString(args, "command"),
                        shell = OptionalString(args, "shell"), timeout_ms = OptionalInt(args, "timeout_ms"), cwd = _fs.Roots[0] }), actionId, timer, ct);
                case "observe": case "click": case "execute": case "batch": case "invoke": case "set_value":
                case "key": case "scroll": case "type":
                    if (action != "observe" && key != actionId) return Fail("E_BAD_ARGS");
                    return await Done(await Task.Run(() => _desktop.Guarded(action, args, DesktopAvailable, ct), ct), timer);
                default: return Fail("E_BAD_ARGS");
            }
        }
        catch (DesktopError e) { return Fail(e.Message); }
    }
}
