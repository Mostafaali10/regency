using Regency.Agent.Core.Tools;
using Regency.Agent.Native;
using System.Text.Json;
using Xunit;

namespace Regency.Agent.Tests;

public class DesktopTests
{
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
