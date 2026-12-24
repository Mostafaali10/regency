import { cookies } from "next/headers";
import ReadFilePanel from "../../read-file-panel";
import { notFound, redirect } from "next/navigation";

type Device = {
  id: string;
  name: string;
  status: string;
  last_seen: string | null;
  agent_version: string | null;
};

function serverBase(): string {
  return process.env.SERVER_INTERNAL_URL ?? "http://localhost:3001";
}

export default async function DevicePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const cookie = (await cookies()).toString();

  const response = await fetch(`${serverBase()}/api/devices`, {
    headers: { cookie },
    cache: "no-store",
  });
  if (response.status === 401) {
    redirect("/signin");
  }
  if (!response.ok) {
    throw new Error(`the device list failed with ${response.status}`);
  }

  const devices = (await response.json()) as Device[];
  // A device belonging to another account is not in this list, so it is a 404 here: the page
  // must not confirm that an id exists for someone else.
  const device = devices.find((entry) => entry.id === id);
  if (!device) {
    notFound();
  }

  return (
    <main>
      <h1>{device.name}</h1>
      <div className="panel">
        <p>
          Status: <strong>{device.status}</strong>
        </p>
        <p className="muted">
          Last seen: {device.last_seen ? new Date(device.last_seen).toLocaleString() : "never"}
          {device.agent_version ? ` · agent v${device.agent_version}` : ""}
        </p>
        <p className="muted">
          Device id: <code>{device.id}</code>
        </p>
      </div>

      <ReadFilePanel deviceId={device.id} />

      <p>
        <a href="/dashboard">Back to devices</a>
      </p>
    </main>
  );
}
