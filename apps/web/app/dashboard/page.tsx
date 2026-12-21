// TODO(regency): load the account's devices from GET /api/devices (server decides
// visibility), render the device list, and add the get-started steps for a new account.
export default function DashboardPage() {
  return (
    <main>
      <h1>Your devices</h1>

      <div className="panel">
        <p>
          <strong>No devices yet.</strong>
        </p>
        <p className="muted">
          Install the Windows agent on the machine you want to control, then pair it from this
          account. Pairing is confirmed on that machine, not here.
        </p>
      </div>

      <p>
        <a href="/dashboard/connect">Connect an AI client</a>
      </p>
    </main>
  );
}
