using System.Diagnostics;
using System.IO;
using System.Net.Http;
using System.Text.Json;

namespace Regency.Agent.Native;

public sealed class BrowserSession : IDisposable
{
    private readonly HttpClient _http = new(new HttpClientHandler { UseProxy = false, AllowAutoRedirect = false })
        { MaxResponseContentBufferSize = 1048576 };
    private readonly SemaphoreSlim _gate = new(1);
    private Process? _process;
    private DirectoryInfo? _profile;
    private int _port;
    private string? _selected;
    private readonly Dictionary<Guid, (string Tab, string Selector, string Signature, long Time)> _observations = [];
    public bool Running => _port > 0 && _process is { HasExited: false };

    private static string? Text(JsonElement a, string key) =>
        a.ValueKind == JsonValueKind.Object && a.TryGetProperty(key, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;
    private static string Need(JsonElement a, string key) => Text(a, key) ?? throw new DesktopError("E_BAD_ARGS");
    private static bool Flag(JsonElement a, string key) => a.TryGetProperty(key, out var v) && v.ValueKind == JsonValueKind.True;
    private static int Number(JsonElement a, string key, int fallback) =>
        a.TryGetProperty(key, out var v) && v.ValueKind == JsonValueKind.Number && v.TryGetInt32(out var n) ? n : fallback;

    private async Task Start(CancellationToken ct)
    {
        if (Running) return;
        Stop();
        var binary = new[] { Environment.SpecialFolder.ProgramFiles, Environment.SpecialFolder.ProgramFilesX86 }
            .SelectMany(folder => new[] { @"Microsoft\Edge\Application\msedge.exe", @"Google\Chrome\Application\chrome.exe" }
                .Select(file => Path.Combine(Environment.GetFolderPath(folder), file)))
            .FirstOrDefault(File.Exists) ?? throw new DesktopError("E_NOT_FOUND");
        var parent = Directory.CreateDirectory(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "Regency", "browser"));
        _profile = parent.CreateSubdirectory(Guid.NewGuid().ToString("N"));
        var info = new ProcessStartInfo(binary) { UseShellExecute = false, CreateNoWindow = true };
        foreach (var arg in new[] { "--headless=new", "--no-first-run", "--no-default-browser-check", "--disable-sync",
            "--disable-extensions", "--disable-background-networking", "--remote-debugging-port=0", "--user-data-dir=" + _profile.FullName, "about:blank" })
            info.ArgumentList.Add(arg);
        _process = Process.Start(info) ?? throw new DesktopError("E_SPAWN_FAILED");
        try
        {
            var file = Path.Combine(_profile.FullName, "DevToolsActivePort");
            while (!_process.HasExited)
            {
                await Task.Delay(60, ct);
                if (!File.Exists(file)) continue;
                var lines = await File.ReadAllLinesAsync(file, ct);
                if (lines.Length < 2 || !int.TryParse(lines[0], out var port) || port is < 1 or > 65535) continue;
                _port = port;
                if ((await Tabs(ct)).Length != 0) return;
            }
            throw new DesktopError("E_SPAWN_FAILED");
        }
        catch { Stop(); throw; }
    }

    private record Tab(string id, string title, string url);
    private async Task<Tab[]> Tabs(CancellationToken ct)
    {
        if (!Running) throw new DesktopError("E_NOT_FOUND");
        using var doc = JsonDocument.Parse(await _http.GetStringAsync($"http://127.0.0.1:{_port}/json/list", ct));
        return doc.RootElement.EnumerateArray().Where(t => Text(t, "type") == "page")
            .Select(t => new Tab(Need(t, "id"), Text(t, "title") ?? "", Need(t, "url"))).ToArray();
    }

    public async Task<object> Run(string tool, JsonElement a, CancellationToken token)
    {
        using var limit = CancellationTokenSource.CreateLinkedTokenSource(token);
        limit.CancelAfter(Math.Clamp(Number(a, "timeout_ms", 15000), 1, 120000));
        if (!await _gate.WaitAsync(0, token)) throw new DesktopError("E_DEVICE_BUSY");
        try
        {
            if (tool != "browser_batch") return await Step(tool, a, limit.Token);
            if (!a.TryGetProperty("steps", out var steps) || steps.ValueKind != JsonValueKind.Array || steps.GetArrayLength() is < 1 or > 100)
                throw new DesktopError("E_BAD_ARGS");
            var results = new List<object>();
            var size = 0;
            foreach (var step in steps.EnumerateArray())
            {
                try
                {
                    var action = Text(step, "action") ?? Need(step, "type");
                    var name = action.StartsWith("browser_", StringComparison.Ordinal) ? action : "browser_" + action;
                    var result = await Step(name, step.TryGetProperty("arguments", out var args) ? args : step, limit.Token);
                    size += JsonSerializer.SerializeToUtf8Bytes(result).Length;
                    if (size > 2000000) throw new DesktopError("E_RANGE_TOO_LARGE");
                    results.Add(new { ok = true, result });
                }
                catch (DesktopError e) when (Flag(a, "continue_on_error") && e.Message != "E_RANGE_TOO_LARGE")
                { results.Add(new { ok = false, error = e.Message }); }
            }
            return new { results };
        }
        catch (OperationCanceledException) when (!token.IsCancellationRequested) { throw new DesktopError("E_TIMEOUT"); }
        finally { _gate.Release(); }
    }

    private static string Url(JsonElement a)
    {
        var value = Need(a, "url");
        if (!Uri.TryCreate(value, UriKind.Absolute, out var uri) || uri.Scheme is not ("http" or "https" or "data"))
            throw new DesktopError("E_BAD_ARGS");
        return value;
    }

    private async Task<object> Step(string tool, JsonElement a, CancellationToken ct)
    {
        if (tool == "browser_status") return new { running = Running };
        if (tool == "browser_start")
        {
            await Start(ct);
            if (Text(a, "url") == null) return new { running = true, tabs = await Tabs(ct) };
            tool = "browser_navigate";
        }
        if (tool == "browser_navigate" && Flag(a, "newTab"))
        {
            using var response = await _http.PutAsync($"http://127.0.0.1:{(Running ? _port : throw new DesktopError("E_NOT_FOUND"))}/json/new?about:blank", null, ct);
            using var doc = JsonDocument.Parse(await response.EnsureSuccessStatusCode().Content.ReadAsStringAsync(ct));
            _selected = Need(doc.RootElement, "id");
        }
        var tabs = await Tabs(ct);
        if (tool == "browser_tabs") return new { tabs };
        var id = Text(a, "targetId") ?? Text(a, "tab_id") ?? _selected ?? tabs.FirstOrDefault()?.id;
        var observation = Guid.Empty;
        string? signature = null;
        if (tool == "computer_browser_act")
        {
            if (!Guid.TryParse(Text(a, "observation_id"), out observation) || !_observations.Remove(observation, out var saved)
                || saved.Selector != Need(a, "selector") || Environment.TickCount64 - saved.Time >= 20000)
                throw new DesktopError("E_TARGET_GONE");
            id = saved.Tab;
            signature = saved.Signature;
        }
        if (id == null || !tabs.Any(t => t.id == id)) throw new DesktopError("E_TARGET_GONE");
        using var cdp = new Cdp();
        await cdp.Connect(_port, id, ct);
        async Task<JsonElement> Eval(string js) => await cdp.Eval(js, ct);
        switch (tool)
        {
            case "browser_navigate":
                var nav = await cdp.Call("Page.navigate", new { url = Url(a) }, ct);
                if (nav.TryGetProperty("errorText", out _)) throw new DesktopError("E_NOT_FOUND");
                while ((await Eval("document.readyState")).GetString() == "loading") await Task.Delay(50, ct);
                _selected = id;
                return new { targetId = id, url = await Eval("location.href") };
            case "browser_eval": return new { value = await Eval(Need(a, "expression")) };
            case "browser_text": return new { text = await Eval("document.body?.innerText ?? ''") };
            case "browser_screenshot":
                var format = Text(a, "format") == "png" ? "png" : "jpeg";
                var capture = await cdp.Call("Page.captureScreenshot", new { format, captureBeyondViewport = Flag(a, "captureBeyondViewport") }, ct);
                var image = Need(capture, "data");
                if (image.Length > 2097152) throw new DesktopError("E_RANGE_TOO_LARGE");
                return new { image_base64 = image, mimeType = "image/" + format };
            case "browser_wait_selector":
                while (!(await Eval("!!document.querySelector(" + JsonSerializer.Serialize(Need(a, "selector")) + ")")).GetBoolean())
                    await Task.Delay(Math.Clamp(Number(a, "poll_ms", 100), 20, 2000), ct);
                return new { found = true };
            case "browser_click": case "browser_type": case "computer_browser_observe": case "computer_browser_act":
                break;
            default: throw new DesktopError("E_BAD_ARGS");
        }
        var selector = Need(a, "selector");
        var kind = tool switch { "browser_click" => "click", "browser_type" => "type",
            "computer_browser_observe" => "observe", _ => Need(a, "kind") };
        if (kind is not ("click" or "type" or "observe")) throw new DesktopError("E_BAD_ARGS");
        var input = JsonSerializer.Serialize(new { selector, kind, signature, text = kind == "type" ? Need(a, "text") : "" });
        var result = await Eval("""
            (p => {
              const nodes = document.querySelectorAll(p.selector), e = nodes[0];
              if (nodes.length !== 1 || e.type === 'password' || e.disabled) return null;
              const state = JSON.stringify([location.href, performance.timeOrigin, e.outerHTML, e.value, e.getBoundingClientRect()]);
              if (p.kind === 'observe') return state;
              if (p.signature !== null && state !== p.signature) return null;
              if (p.kind === 'click') e.click();
              else {
                if (!(e instanceof HTMLInputElement || e instanceof HTMLTextAreaElement) || e.readOnly || e.type === 'file') return null;
                e.value = p.text;
                e.dispatchEvent(new Event('input', {bubbles:true}));
                e.dispatchEvent(new Event('change', {bubbles:true}));
              }
              return true;
            })(
            """ + input + ")");
        if (result.ValueKind == JsonValueKind.Null) throw new DesktopError(signature == null ? "E_ELEMENT_NOT_FOUND" : "E_TARGET_GONE");
        if (kind == "observe")
        {
            var now = Environment.TickCount64;
            foreach (var key in _observations.Where(x => now - x.Value.Time >= 20000).Select(x => x.Key).ToArray()) _observations.Remove(key);
            if (_observations.Count >= 64 || result.GetString()!.Length > 65536) throw new DesktopError("E_LIMIT");
            observation = Guid.NewGuid();
            _observations[observation] = (id, selector, result.GetString()!, now);
            return new { observation_id = observation, tab_id = id, selector };
        }
        if (Text(a, "expect_url_contains") is { } url && !(await Eval("location.href")).GetString()!.Contains(url)
            || Text(a, "expect_text_contains") is { } text && !(await Eval("document.body.innerText")).GetString()!.Contains(text))
            throw new DesktopError("E_TARGET_GONE");
        return new { applied = true };
    }

    private void Stop()
    {
        if (_process is { HasExited: false })
        {
            _process.Kill(entireProcessTree: true);
            _process.WaitForExit(3000);
        }
        _process?.Dispose();
        if (_profile != null && Guid.TryParseExact(_profile.Name, "N", out _))
        {
            try { _profile.Delete(recursive: true); }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
            _profile = null;
        }
        _process = null;
        _selected = null;
        _port = 0;
        _observations.Clear();
    }

    public void Dispose() { Stop(); _http.Dispose(); _gate.Dispose(); }
}
