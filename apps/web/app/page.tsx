export default function LandingPage() {
  return (
    <main>
      <h1>Regency</h1>
      <p className="muted">
        Regency lets your own AI client work on your Windows PC. You install a small agent, you
        connect the client, and the AI decides what to do. Regency only carries the action out.
      </p>

      <h2>Three guarantees</h2>

      <div className="panel">
        <strong>1. Approval happens on your device.</strong>
        <p className="muted">
          Your device can automatically create new plain .txt files directly in Documents/Regency Data
          within the 256-file and 10 MiB limits. Other writes, deletes, commands and privileged
          actions require your approval on the machine.
        </p>
      </div>

      <div className="panel">
        <strong>2. Your content is not stored on our servers.</strong>
        <p className="muted">
          A request passes through the server in memory on its way to your PC, and the answer
          comes back the same way. Nothing is written to disk: no file contents, no command
          output, no screenshots. What is kept is metadata: which tool ran, when, and what you
          decided.
        </p>
      </div>

      <div className="panel">
        <strong>3. The limits are enforced on the device.</strong>
        <p className="muted">
          Allowed folders, scopes and the device key are checked by the agent itself, not only by
          the server, so a compromised server cannot reach anything outside what you granted.
          Inside those folders it can still ask for a read, which is what the read scope is for;
          every call is recorded, and you can revoke the machine from your dashboard.
        </p>
      </div>

      <p>
        <a className="button" href="/signin">
          Sign in
        </a>
      </p>
      <p className="muted">The beta is invite-only while the device path is being proven.</p>
      <p className="muted">
        <a href="/terms">Terms</a> · <a href="/privacy">Privacy</a>
      </p>
    </main>
  );
}
