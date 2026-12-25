import { PROTOCOL_VERSION } from '@regency/protocol';

/**
 * Where a client points.
 *
 * This used to be a constant reading https://regency.example.com, on a page that also said the
 * endpoint answered 501: both were true before the transport existed and neither has been since.
 * The address comes from the deployment now (NEXT_PUBLIC_ is inlined into the bundle), and the
 * steps are the ones that actually work against it.
 */
const SERVER_URL = process.env.NEXT_PUBLIC_MCP_URL ?? 'https://mcp.wolfx.store';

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
          The endpoint speaks OAuth 2.1. Your client registers itself, sends you here to sign in
          and approve it, and comes back with an access token bound to this server.
        </p>
      </div>

      <h2>Steps</h2>
      <ol>
        <li>Install the agent on the Windows machine and approve it locally.</li>
        <li>
          Add <code>{SERVER_URL}/mcp</code> as a custom connector in your client.
        </li>
        <li>Sign in here when the client opens the browser, and approve the connection.</li>
        <li>Ask the client to list the files in an allowed folder to confirm it works.</li>
      </ol>

      <p className="muted">
        A client that answers 401 is asking you to finish step 3: the token it holds is not one
        this server issued, or it has expired and the client has not refreshed it yet.
      </p>

      <p className="muted">Channel protocol version: v{PROTOCOL_VERSION}.</p>

      <p>
        <a href="/dashboard">Back to devices</a>
      </p>
    </main>
  );
}
