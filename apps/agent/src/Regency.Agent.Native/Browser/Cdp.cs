using System.IO;
using System.Net.WebSockets;
using System.Text.Json;

namespace Regency.Agent.Native;

internal sealed class Cdp : IDisposable
{
    private readonly ClientWebSocket _socket = new();
    private int _id;
    internal Task Connect(int port, string id, CancellationToken ct) =>
        _socket.ConnectAsync(new Uri($"ws://127.0.0.1:{port}/devtools/page/{Uri.EscapeDataString(id)}"), ct);

    internal async Task<JsonElement> Call(string method, object args, CancellationToken ct)
    {
        var request = JsonSerializer.SerializeToUtf8Bytes(new { id = ++_id, method, @params = args });
        await _socket.SendAsync(request.AsMemory(), WebSocketMessageType.Text, true, ct);
        var buffer = new byte[16384];
        while (true)
        {
            using var data = new MemoryStream();
            while (true)
            {
                var frame = await _socket.ReceiveAsync(buffer.AsMemory(), ct);
                if (frame.MessageType != WebSocketMessageType.Text) throw new DesktopError("E_TARGET_GONE");
                if (data.Length + frame.Count > 3000000) throw new DesktopError("E_RANGE_TOO_LARGE");
                data.Write(buffer, 0, frame.Count);
                if (frame.EndOfMessage) break;
            }
            using var doc = JsonDocument.Parse(data.GetBuffer().AsMemory(0, (int)data.Length));
            var response = doc.RootElement;
            if (!response.TryGetProperty("id", out var id) || id.GetInt32() != _id) continue;
            if (!response.TryGetProperty("result", out var result)) throw new DesktopError("E_BAD_ARGS");
            return result.Clone();
        }
    }

    internal async Task<JsonElement> Eval(string expression, CancellationToken ct)
    {
        var result = await Call("Runtime.evaluate", new { expression, returnByValue = true, awaitPromise = true }, ct);
        if (result.TryGetProperty("exceptionDetails", out _)) throw new DesktopError("E_BAD_ARGS");
        return result.GetProperty("result").TryGetProperty("value", out var value)
            ? value : JsonSerializer.SerializeToElement<object?>(null);
    }

    public void Dispose() => _socket.Dispose();
}
