// TODO(regency): fetch this device's status, last seen, version and usage from the server,
// and wire the revoke button (DELETE /api/devices/:id) which must kill the live socket.
export default async function DevicePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;

  return (
    <main>
      <h1>Device</h1>
      <p className="muted">
        Device id: <code>{id}</code>
      </p>

      <div className="panel">
        <p>Status, last seen, agent version and usage will be shown here.</p>
        <p className="muted">
          Nothing on this page is live yet: the device routes return an empty list until the
          account-scoped queries exist.
        </p>
      </div>

      <p>
        <a href="/dashboard">Back to devices</a>
      </p>
    </main>
  );
}
