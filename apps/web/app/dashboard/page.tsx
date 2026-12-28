import { DevicesPanel } from './devices-panel';
import { SafetyPanel } from './safety-panel';
import { ConnectionsPanel } from './connections-panel';
import { PasskeyPanel } from './passkey-panel';

// The session check lives in this route's layout: see layout.tsx.
export default function DashboardPage() {
  return (
    <main className="dashboard">
      <div className="overview">
        <div><span className="eyebrow">Dashboard</span><h1>Workspace</h1></div>
        <a className="button secondary" href="#safety">Stop switch ↓</a>
      </div>
      <nav className="setup" aria-label="Setup">
        <a href="#passkeys">Add a passkey</a>
        <a href="/download">Download Windows agent</a>
        <a href="#devices">Approve your PC</a>
        <a href="/dashboard/connect">Connect an AI client</a>
      </nav>
      <div className="columns">
        <div>
          <section id="devices">
            <h2>Your devices</h2>
            <DevicesPanel />
          </section>
          <ConnectionsPanel />
          <section id="passkeys">
            <h2>Passkeys</h2>
            <PasskeyPanel />
          </section>
        </div>
        <section id="safety">
          <h2>Stop switch</h2>
          <SafetyPanel />
        </section>
      </div>
    </main>
  );
}
