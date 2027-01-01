import { cookies } from "next/headers";
import { ConnectionsPanel } from "../../connections-panel";
import ReadFilePanel from "../../read-file-panel";
import { RefreshOnRestore } from "../../refresh-on-restore";
import { notFound, redirect } from "next/navigation";
import { readDevices, resolveDevice } from "../../device-detail";
import { deviceState, deviceStateLabel, lastSeenLabel } from "../../device-status";

function serverBase(): string {
  return process.env.SERVER_INTERNAL_URL ?? "http://localhost:3001";
}

export default async function DevicePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const cookie = (await cookies()).toString();

  // The account's own list decides whether this id exists at all, so a device that belongs to
  // someone else cannot answer differently here than it does in the list.
  const devices = await readDevices(serverBase(), cookie);
  if (devices === null) {
    redirect("/signin");
  }

  const lookup = resolveDevice(devices, id);
  if (lookup.kind === "missing") {
    notFound();
  }
  const device = lookup.device;

  return (
    <main>
      <RefreshOnRestore />
      <h1>{device.name}</h1>
      <div className="panel">
        <p>
          Status:{" "}
          <strong>{deviceStateLabel(deviceState(device.status, device.connected ?? false))}</strong>
        </p>
        <p className="muted">
          Last seen: {lastSeenLabel(device.last_seen)}
          {device.agent_version ? ` · agent v${device.agent_version}` : ""}
        </p>
        <p className="muted">
          Device id: <code>{device.id}</code>
        </p>
      </div>

      {device.scopes && <p>Device permissions: {device.scopes.join(", ") || "None"}</p>}
      <ConnectionsPanel device={{ id: device.id, name: device.name }} />
      <ReadFilePanel deviceId={device.id} />

      <p>
        <a href="/dashboard">Back to devices</a>
      </p>
    </main>
  );
}
