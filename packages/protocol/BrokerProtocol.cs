using System.Buffers.Binary;
using System.IO.Pipes;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace Regency.Protocol;

internal sealed record BrokerRequest(Guid Device, string Action, string ActionId, JsonElement Arguments);
internal sealed record BrokerReply(string? Error, JsonElement Result)
{
    internal static BrokerReply Ok(object result) => new(null, JsonSerializer.SerializeToElement(result));
    internal static BrokerReply Deny(string error) => new(error, JsonSerializer.SerializeToElement<object?>(null));
}

internal static class BrokerProtocol
{
    internal const string Service = "RegencyPrivileged";
    internal const string RegistryPath = @"SOFTWARE\Regency\Broker";
    internal static string Pipe(Guid enrollment) => $"Regency.Privileged.v1.{enrollment:N}";
    internal const int Limit = 16384;
    internal static bool IsAction(string? action) => action is "service_query" or "service_control"
        or "process_start" or "file_read_text" or "file_write_text" or "native_interactive";

    private static byte[] Tag(byte[] key, string direction, byte[] transcript, byte[] body)
    {
        using var hash = IncrementalHash.CreateHMAC(HashAlgorithmName.SHA256, key);
        hash.AppendData(Encoding.ASCII.GetBytes("Regency.v1." + direction));
        hash.AppendData(transcript);
        hash.AppendData(body);
        return hash.GetHashAndReset();
    }

    private static async Task Send(Stream stream, byte[] key, string label, byte[] transcript, object message, CancellationToken ct)
    {
        var json = JsonSerializer.SerializeToUtf8Bytes(message);
        if (json.Length > Limit) throw new InvalidDataException();
        var frame = new byte[4 + json.Length];
        BinaryPrimitives.WriteInt32BigEndian(frame, json.Length);
        json.CopyTo(frame, 4);
        await stream.WriteAsync(frame, ct);
        await stream.WriteAsync(Tag(key, label, transcript, frame), ct);
    }

    private static async Task<T> Receive<T>(Stream stream, byte[] key, string label, byte[] transcript, CancellationToken ct)
    {
        var header = new byte[4];
        await stream.ReadExactlyAsync(header, ct);
        var size = BinaryPrimitives.ReadInt32BigEndian(header);
        if (size is < 1 or > Limit) throw new InvalidDataException();
        var frame = new byte[size + 4];
        header.CopyTo(frame, 0);
        await stream.ReadExactlyAsync(frame.AsMemory(4), ct);
        var tag = new byte[32];
        await stream.ReadExactlyAsync(tag, ct);
        if (!CryptographicOperations.FixedTimeEquals(tag, Tag(key, label, transcript, frame))) throw new CryptographicException();
        return JsonSerializer.Deserialize<T>(frame.AsSpan(4), new JsonSerializerOptions
        {
            AllowDuplicateProperties = false,
            RespectNullableAnnotations = true,
            RespectRequiredConstructorParameters = true,
            UnmappedMemberHandling = System.Text.Json.Serialization.JsonUnmappedMemberHandling.Disallow,
        }) ?? throw new InvalidDataException();
    }

    internal static async Task<BrokerReply> Exchange(Stream stream, byte[] key, BrokerRequest request, CancellationToken ct)
    {
        var client = RandomNumberGenerator.GetBytes(32);
        await stream.WriteAsync(client, ct);
        var service = await Receive<byte[]>(stream, key, "challenge", client, ct);
        if (service.Length != 32) throw new CryptographicException();
        byte[] transcript = [..client, ..service];
        try { await Send(stream, key, "proposal", transcript, request, ct); }
        catch (InvalidDataException) { return BrokerReply.Deny("E_RANGE_TOO_LARGE"); }
        return await Receive<BrokerReply>(stream, key, "result", transcript, ct);
    }

    internal static async Task Serve(NamedPipeServerStream stream, byte[] key, Func<bool> verifyPeer,
        Func<BrokerRequest, BrokerReply> handle, CancellationToken ct)
    {
        var client = new byte[32];
        await stream.ReadExactlyAsync(client, ct);
        if (!verifyPeer()) throw new UnauthorizedAccessException();
        var service = RandomNumberGenerator.GetBytes(32);
        await Send(stream, key, "challenge", client, service, ct);
        byte[] transcript = [..client, ..service];
        var request = await Receive<BrokerRequest>(stream, key, "proposal", transcript, ct);
        ct.ThrowIfCancellationRequested();
        if (!verifyPeer() || !stream.IsConnected) throw new UnauthorizedAccessException();
        await Send(stream, key, "result", transcript, handle(request), ct);
    }
}
