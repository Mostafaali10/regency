import { DevicesPanel } from './devices-panel';
import { SafetyPanel } from './safety-panel';
import { ConnectionsPanel } from './connections-panel';
import { PasskeyPanel } from './passkey-panel';

// The session check lives in this route's layout: see layout.tsx.
export default function DashboardPage() {
  return (
    <main className="doc">
      <h1>Your devices</h1>
      <DevicesPanel />

      <h2>Stop switch</h2>
      <SafetyPanel />
      <ConnectionsPanel />

      <h2>Passkeys</h2>
      <PasskeyPanel />

      <h2>Get started</h2>
      <ol className="muted">
        <li>Add a passkey here within five minutes of signing in.</li>
        <li>
          Install the agent on the Windows PC you want to control.
          <p><a className="button" href="/download">Download Windows agent</a></p>
        </li>
        <li>Pair it on the machine, then approve it here with your passkey.</li>
        <li>Connect your AI client once the device is approved.</li>
      </ol>

      <p>
        <a href="/dashboard/connect">Connect an AI client</a>
      </p>
    </main>
  );
}
