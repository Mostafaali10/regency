import { PROTOCOL_VERSION } from '@regency/protocol';

// TODO(regency): read the server URL from the live endpoint config instead of a constant,
// and render the OAuth steps only for the clients that work today.
const SERVER_URL = 'https://regency.example.com';

export default function ConnectPage() {
  return (
    <main>
      <h1>Connect your AI client</h1>

      <div className="panel">
        <p>MCP server URL</p>
        <p>
          <code>{SERVER_URL}/mcp</code>
        </p>
        <p className="muted">
          The endpoint answers 501 until the MCP transport is wired. The URL shape is the one the
          plan fixes: one host, <code>/mcp</code> for clients, <code>/agent-ws</code> for agents.
        </p>
      </div>

      <h2>Steps</h2>
      <ol>
        <li>Install the agent on the Windows machine and approve it locally.</li>
        <li>Add this server URL to your AI client.</li>
        <li>Authorise the client in the browser when it asks.</li>
        <li>Ask the client to list files in an allowed folder to confirm it works.</li>
      </ol>

      <p className="muted">
        Channel protocol version: v{PROTOCOL_VERSION}. OAuth discovery, the numbered copy-paste
        prompt and the per-client notes are still to be written.
      </p>

      <p>
        <a href="/dashboard">Back to devices</a>
      </p>
    </main>
  );
}
