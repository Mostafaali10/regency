namespace Regency.Protocol;

// The server contract test checks these empty-payload controls against MessageSchema.
internal static class StopMessages
{
    internal const string Pause = "pause";
    internal const string Revoke = "revoke";
    internal const string Acknowledged = "stop_ack";
}
