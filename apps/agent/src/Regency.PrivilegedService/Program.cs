using System.IO.Pipes;

// The privileged broker. It runs as LocalSystem, it is opt-in, and it exists so that an elevated
// action can be requested without ever running the agent as admin.
//
// TODO(regency): implement the request loop: HMAC over the exact request with a secret held in
// DPAPI, a check that the caller's SID is the signed-in user, a per-request journal entry, and a
// refusal for anything without a device approval. There is no path here that elevates because a
// command line says so.
const string PipeName = "regency-privileged";

using var server = new NamedPipeServerStream(
    PipeName,
    PipeDirection.InOut,
    maxNumberOfServerInstances: 1,
    PipeTransmissionMode.Byte,
    PipeOptions.Asynchronous);

await server.WaitForConnectionAsync();

Console.WriteLine("broker: a client connected, the request loop is not implemented yet");
