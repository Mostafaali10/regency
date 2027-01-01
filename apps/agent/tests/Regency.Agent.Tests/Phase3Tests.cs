using Regency.Agent.Core.Tools;
using Regency.Agent.Journal;
using Regency.Agent.Native;
using System.Text.Json;
using Xunit;

namespace Regency.Agent.Tests;

public class Phase3Tests : IDisposable
{
    private readonly DirectoryInfo _root = Directory.CreateTempSubdirectory();
    private readonly ToolDispatcher _device;
    private readonly ActionJournal _journal;

    public Phase3Tests()
    {
        _journal = new ActionJournal(Path.Combine(_root.FullName, "journal"));
        _device = new ToolDispatcher(new FsTools([_root.FullName]), _journal) { DesktopAvailable = () => false };
    }

    public void Dispose() { _device.Dispose(); _root.Delete(true); }

    private Task<ToolOutcome> Call(string name, object args, string? key = null) =>
        _device.ExecuteAsync(name, JsonSerializer.SerializeToElement(args), key ?? Guid.NewGuid().ToString(), default);

    private static JsonElement Value(ToolOutcome outcome)
    {
        Assert.True(outcome.Ok, outcome.ErrorCode);
        return JsonSerializer.SerializeToElement(outcome.Result);
    }

    [Fact]
    public void GuardRefusesUnknownFramesBeforeAnyInput()
    {
        var desktop = new Desktop();
        var args = JsonSerializer.SerializeToElement(new { observation_id = Guid.NewGuid(), x = 0, y = 0 });
        Assert.Equal("E_TARGET_GONE", Assert.Throws<DesktopError>(() =>
            desktop.Guarded("click", args, () => true, default)).Message);
    }

    [Fact]
    public async Task AdminHasNoRemoteMapping()
    {
        Assert.False(Value(await Call("windows_admin_status", new { })).GetProperty("provisioned").GetBoolean());
        Assert.Equal("E_NOT_IMPLEMENTED", (await Call("windows_admin", new { action = "service_control" })).ErrorCode);
        Assert.Equal("E_UNKNOWN_TOOL", (await Call("call_device_tool", new { tool = "windows_admin_status" })).ErrorCode);
    }

    [Fact]
    public async Task InterruptedActionRemainsUnknownAcrossRestart()
    {
        var key = Guid.NewGuid().ToString();
        _journal.Reserve(key);
        var recovered = new ActionJournal(_journal.DirectoryPath);
        Assert.Equal(JournalState.Unknown, recovered.Query(key)!.State);
        var args = new { idempotency_key = key };
        Assert.Equal("unknown", Value(await Call("computer_operation_status", args)).GetProperty("state").GetString());
        Assert.Equal("E_ACTION_REPLAYED", (await Call("computer_execute", args, key)).ErrorCode);
        Assert.Equal("E_SCOPE_DENIED", (await Call("computer_background_task", new { kind = "process_run", requires_admin = true })).ErrorCode);
    }

    [Fact]
    public async Task BackgroundReadIsJournaledAndCannotReplay()
    {
        var path = Path.Combine(_root.FullName, "sample.txt");
        File.WriteAllText(path, "sample");
        var key = Guid.NewGuid().ToString();
        var args = new { kind = "file_read", path, idempotency_key = key };
        Assert.Equal("sample", Value(await Call("computer_background_task", args, key)).GetProperty("text").GetString());
        Assert.Equal("E_ACTION_REPLAYED", (await Call("computer_background_task", args, key)).ErrorCode);
        Assert.Equal("done", Value(await Call("computer_operation_status", args)).GetProperty("state").GetString());
        Assert.Equal("E_NO_INTERACTIVE_SESSION", (await Call("computer_observe", new { })).ErrorCode);
        Assert.False(Value(await Call("computer_plan", new { kind = "desktop" })).GetProperty("available").GetBoolean());
    }

    [Fact]
    public async Task FreshProfileRejectsNonWebNavigationAndRunsLocalPage()
    {
        using var browser = new BrowserSession();
        async Task<JsonElement> Run(string name, object args) =>
            JsonSerializer.SerializeToElement(await browser.Run(name, JsonSerializer.SerializeToElement(args), default));
        try { await Run("browser_start", new { }); }
        catch (DesktopError e) when (e.Message == "E_NOT_FOUND") { Console.WriteLine("No Chromium installation."); return; }
        await Run("browser_navigate", new { url = "data:text/html,%3Cbutton%3ETest%3C/button%3E" });
        Assert.Equal("Test", (await Run("browser_text", new { })).GetProperty("text").GetString());
        Assert.Equal("E_BAD_ARGS", (await Assert.ThrowsAsync<DesktopError>(() =>
            Run("browser_navigate", new { url = "file:///invalid" }))).Message);
        await Run("browser_click", new { selector = "button" });
        await Run("browser_batch", new { steps = new[] { new { action = "text" } } });
    }

    [Fact]
    public async Task IsolatedBrowserControlsOnlyItsOwnPage()
    {
        Assert.False(Value(await Call("browser_status", new { })).GetProperty("running").GetBoolean());
        var start = await Call("browser_start", new { });
        if (start.ErrorCode == "E_NOT_FOUND") { Console.WriteLine("Chromium unavailable, skipping live browser exercise."); return; }
        Value(start);
        var url = "data:text/html," + Uri.EscapeDataString("<input id='a'><button onclick='this.textContent=42'>Hello</button>");
        Value(await Call("browser_navigate", new { url }));
        var tab = Value(await Call("browser_tabs", new { })).GetProperty("tabs")[0].GetProperty("id").GetString();
        Assert.Contains("Hello", Value(await Call("browser_text", new { })).GetRawText());
        Value(await Call("browser_wait_selector", new { selector = "#a" }));
        Value(await Call("browser_type", new { selector = "#a", text = "abc" }));
        Assert.Contains("abc", Value(await Call("browser_eval", new { expression = "document.querySelector('#a').value" })).GetRawText());
        var observed = Value(await Call("computer_browser_observe", new { tab_id = tab, selector = "button" }));
        Value(await Call("browser_eval", new { expression = "document.querySelector('button').textContent='Changed'" }));
        var staleKey = Guid.NewGuid().ToString();
        Assert.Equal("E_TARGET_GONE", (await Call("computer_browser_act", new {
            observation_id = observed.GetProperty("observation_id").GetString(), selector = "button",
            kind = "click", idempotency_key = staleKey }, staleKey)).ErrorCode);
        observed = Value(await Call("computer_browser_observe", new { tab_id = tab, selector = "button" }));
        var key = Guid.NewGuid().ToString();
        var args = new { observation_id = observed.GetProperty("observation_id").GetString(), selector = "button", kind = "click", idempotency_key = key };
        Value(await Call("computer_browser_act", args, key));
        var other = Guid.NewGuid().ToString();
        Assert.Equal("E_TARGET_GONE", (await Call("computer_browser_act", args with { idempotency_key = other }, other)).ErrorCode);
        Assert.Contains("42", Value(await Call("browser_text", new { })).GetRawText());
        Assert.NotEmpty(Value(await Call("browser_screenshot", new { format = "png" })).GetProperty("image_base64").GetString()!);
        Assert.Equal("E_BAD_ARGS", (await Call("browser_navigate", new { url = "file:///invalid" })).ErrorCode);
    }
}
