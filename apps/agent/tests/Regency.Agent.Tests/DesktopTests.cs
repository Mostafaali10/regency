using Regency.Agent.Core.Tools;
using Regency.Agent.Native;
using System.Text.Json;
using Xunit;

namespace Regency.Agent.Tests;

public class DesktopTests
{
    [Theory]
    [InlineData("native_call")]
    [InlineData("native_batch")]
    [InlineData("desktop_batch")]
    [InlineData("click_preview")]
    [InlineData("semantic_batch")]
    [InlineData("focus_window")]
    [InlineData("ui_invoke")]
    [InlineData("ui_set_value")]
    [InlineData("mouse")]
    [InlineData("scroll")]
    [InlineData("hotkey")]
    [InlineData("type_text")]
    [InlineData("clipboard_set")]
    [InlineData("launch_app")]
    [InlineData("ui_click")]
    [InlineData("ui_type")]
    public async Task InputRequiresJournalAndUnlockedSession(string name)
    {
        var folder = Directory.CreateTempSubdirectory();
        try
        {
            var fs = new FsTools([folder.FullName]);
            var args = JsonSerializer.SerializeToElement(new { });
            using var missing = new ToolDispatcher(fs);
            Assert.Equal("E_NO_JOURNAL", (await missing.ExecuteAsync(name, args, "test", default)).ErrorCode);
            var journal = new Regency.Agent.Journal.ActionJournal(Path.Combine(folder.FullName, "journal"));
            using var device = new ToolDispatcher(fs, journal) { DesktopAvailable = () => false };
            Assert.Equal("E_NO_INTERACTIVE_SESSION", (await device.ExecuteAsync(name, args, "test", default)).ErrorCode);
            Assert.Equal("E_ACTION_REPLAYED", (await device.ExecuteAsync(name, args, "test", default)).ErrorCode);
        }
        finally { folder.Delete(true); }
    }

    [Theory]
    [InlineData(100)]
    [InlineData(150)]
    [InlineData(200)]
    public void PreviewPixelsMapToPhysicalWindow(int scale)
    {
        var rect = new System.Drawing.Rectangle(-1200, 20, 8 * scale, 6 * scale);
        var p = Desktop.PixelMap(rect, 400, 300, 800, 600);
        Assert.Equal(-1200 + 4 * scale, p.X);
        Assert.Equal(20 + 3 * scale, p.Y);
        Assert.Throws<DesktopError>(() => Desktop.PixelMap(rect, 800, 300, 800, 600));
    }

    [Fact]
    public void BatchDeadlineStopsBeforeTheNextStep()
    {
        var desktop = new Desktop();
        var args = JsonSerializer.SerializeToElement(new
        {
            timeout_ms = 500, continue_on_error = true,
            steps = new object[] { new { action = "sleep", ms = 5000 }, new { action = "ping" } },
        });
        var error = Assert.Throws<DesktopError>(() => desktop.Act("native_batch", args, () => true, default));
        Assert.Equal("E_TIMEOUT", error.Message);
    }

    [Fact]
    public void LaunchRefusesAFileOutsideConfiguredRoots()
    {
        var desktop = new Desktop { AllowedPath = _ => false };
        var args = JsonSerializer.SerializeToElement(new { file = Path.Combine(Path.GetTempPath(), "denied.txt") });
        Assert.Equal("E_PATH_DENIED", Assert.Throws<DesktopError>(() =>
            desktop.Act("launch_app", args, () => true, default)).Message);
    }

    [Fact]
    public void RejectsNestedBatchesAndStopsOrContinuesAsRequested()
    {
        var desktop = new Desktop();
        object Run(string name, object args) => desktop.Act(name, JsonSerializer.SerializeToElement(args), () => true, default);
        Assert.Equal("E_BAD_ARGS", Assert.Throws<DesktopError>(() => Run("native_call", new { action = "batch" })).Message);
        var steps = new[] { new { action = "unknown" }, new { action = "ping" } };
        Assert.Throws<DesktopError>(() => Run("native_batch", new { steps }));
        var results = JsonSerializer.SerializeToElement(Run("native_batch", new { steps, continue_on_error = true })).GetProperty("results");
        Assert.Equal(2, results.GetArrayLength());
        Assert.True(results[1].GetProperty("ok").GetBoolean());
    }
    [Fact]
    public async Task ObserveOnlyTheTestWindow()
    {
        var ready = new TaskCompletionSource<System.Windows.Forms.Form>(TaskCreationOptions.RunContinuationsAsynchronously);
        var thread = new Thread(() =>
        {
            using var form = new System.Windows.Forms.Form { Text = "Regency UIA test", ShowInTaskbar = false,
                StartPosition = System.Windows.Forms.FormStartPosition.Manual, Left = -10000 };
            form.Controls.Add(new System.Windows.Forms.Button { Text = "Test button", AccessibleName = "Test button" });
            form.Shown += (_, _) => ready.TrySetResult(form);
            System.Windows.Forms.Application.Run(form);
        }) { IsBackground = true };
        thread.SetApartmentState(ApartmentState.STA);
        thread.Start();
        var host = await ready.Task.WaitAsync(TimeSpan.FromSeconds(10));
        try
        {
            var hwnd = host.Handle.ToInt64();
            var desktop = new Desktop();
            var args = JsonSerializer.SerializeToElement(new { hwnd, name = "Test button", format = "png" });
            foreach (var tool in new[] { "list_windows", "wait_window", "ui_tree", "ui_find", "semantic_snapshot" })
            {
                var json = JsonSerializer.Serialize(desktop.Observe(tool, args, default));
                Assert.Contains(tool is "list_windows" or "wait_window" ? "Regency UIA test" : "Test button", json);
            }
            foreach (var tool in new[] { "screenshot", "observe_desktop" })
            {
                var capture = JsonSerializer.SerializeToElement(desktop.Observe(tool, args, default));
                Assert.StartsWith("iVBOR", capture.GetProperty("image_base64").GetString());
            }
        }
        finally { host.BeginInvoke(host.Close); }
    }
    [Theory]
    [InlineData("observe_desktop")]
    [InlineData("semantic_snapshot")]
    [InlineData("screenshot")]
    [InlineData("list_windows")]
    [InlineData("foreground_window")]
    [InlineData("ui_tree")]
    [InlineData("ui_find")]
    [InlineData("clipboard_get")]
    [InlineData("wait_window")]
    public async Task NoDesktopFailsClosed(string name)
    {
        var dispatcher = new ToolDispatcher(new FsTools([Path.GetTempPath()])) { DesktopAvailable = () => false };
        var outcome = await dispatcher.ExecuteAsync(name, JsonSerializer.SerializeToElement(new { }), "read", default);
        Assert.Equal("E_NO_INTERACTIVE_SESSION", outcome.ErrorCode);
    }

    [Fact]
    public void ObservationsAreSingleUseAndExpire()
    {
        var store = new ObservationStore();
        var id = store.Remember(123, 100);
        Assert.False(store.Consume(id, 456, 101));
        Assert.True(store.Consume(id, 123, 101));
        Assert.False(store.Consume(id, 123, 102));
        Assert.False(store.Consume(store.Remember(123, 100), 123, 60100));
    }

    [Fact]
    public void CapturePreservesAspectRatio()
    {
        Assert.Equal((800, 450), Desktop.Scale(1920, 1080, 800, 600));
        Assert.Equal((400, 300), Desktop.Scale(400, 300, 800, 600));
    }
}
