import { DevicesPanel } from './devices-panel';
import { SafetyPanel } from './safety-panel';
import { PasskeyPanel } from './passkey-panel';

// The session check lives in this route's layout: see layout.tsx.
export default function DashboardPage() {
  return (
    <main>
      <h1>Your devices</h1>
      <DevicesPanel />

      <h2>Stop switch</h2>
      <SafetyPanel />

      <h2>Passkeys</h2>
      <PasskeyPanel />

      <h2>Get started</h2>
      <ol className="muted">
        <li>Install the Windows agent on the machine you want to control.</li>
        <li>Pair it from this account. The confirmation happens on that machine, not here.</li>
        <li>Connect your AI client once a device is paired.</li>
      </ol>

      <p>
        <a href="/dashboard/connect">Connect an AI client</a>
      </p>
    </main>
  );
}
