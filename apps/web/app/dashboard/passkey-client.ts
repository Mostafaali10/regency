import { startAuthentication, startRegistration } from "@simplewebauthn/browser";

type Intent =
  | { action: "device.add" | "device.revoke" | "passkey.remove"; resourceId: string }
  | { action: "device.scopes"; resourceId: string; scopes: string[] }
  | { action: "passkey.add"; name: string }
  | { action: "client.revoke"; resourceId: string }
  | { action: "client.scopes"; resourceId: string; scopes: string[] }
  | { action: "audit.export" | "account.resume" };

function post(path: string, payload: object, headers: Record<string, string> = {}) {
  return fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(payload),
    cache: "no-store",
  });
}

async function confirmation(intent: Intent) {
  const options = await post("/api/step-up/options", intent);
  if (options.status === 409) throw new Error("Add a passkey first.");
  if (!options.ok) throw new Error("Could not start confirmation.");
  const optionsJSON = await options.json();
  const response = await startAuthentication({ optionsJSON });
  const verified = await post("/api/step-up/verify", {
    action: intent.action, challenge: optionsJSON.challenge, response,
  });
  if (!verified.ok) throw new Error("Confirmation failed.");
  const { proof } = await verified.json();
  return { "x-regency-step-up": proof as string };
}

// Proofs stay in the initiating request flow. Another tab cannot pick one up.
export async function sendWithStepUp(
  intent: Intent,
  send: (headers: Record<string, string>) => Promise<Response>,
): Promise<Response> {
  // Ask without a proof first: the server answers 428 only when it needs a confirmation.
  const direct = await send({});
  if (direct.status !== 428) return direct;

  // A passkey is optional. Use one when the account has it, and fall back to a fresh sign-in
  // when it does not, or when the browser will not produce an assertion.
  const listed = await fetch("/api/passkeys", { cache: "no-store" });
  const keys = listed.ok ? ((await listed.json()) as unknown[]) : [];
  if (keys.length) {
    try {
      return await send(await confirmation(intent));
    } catch {
      // A passkey that cannot be used must not be a dead end.
    }
  }

  const minted = await post("/api/step-up/sign-in", intent);
  if (minted.ok) {
    const { proof } = (await minted.json()) as { proof: string };
    return send({ "x-regency-step-up": proof });
  }
  if (minted.status === 428) {
    // The sign-in is older than the window, so signing in again is the confirmation.
    window.location.assign("/signin?fresh=1");
  }
  return minted;
}

export async function enrolPasskey(name: string): Promise<void> {
  let headers: Record<string, string> = {};
  const begin = () => post("/api/passkeys/options", { name }, headers);
  let options = await begin();
  if (options.status === 428) {
    headers = await confirmation({ action: "passkey.add", name });
    options = await begin();
  }
  if (options.status === 403) throw new Error("E_FRESH_SIGN_IN");
  if (!options.ok) throw new Error("Could not start registration.");
  const optionsJSON = await options.json();
  const response = await startRegistration({ optionsJSON });
  const stored = await post("/api/passkeys", { response, name, challenge: optionsJSON.challenge }, headers);
  if (!stored.ok) throw new Error("Registration failed.");
}
