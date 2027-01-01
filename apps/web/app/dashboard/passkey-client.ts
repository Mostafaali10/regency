import { startAuthentication, startRegistration } from "@simplewebauthn/browser";

type Intent =
  | { action: "device.add" | "device.revoke" | "passkey.remove"; resourceId: string }
  | { action: "device.scopes"; resourceId: string; scopes: string[] }
  | { action: "passkey.add"; name: string }
  | { action: "client.revoke"; resourceId: string; deviceId?: string }
  | { action: "client.scopes"; resourceId: string; deviceId?: string; scopes: string[] }
  | { action: "audit.export" | "account.resume" };

function post(path: string, payload: object, headers: Record<string, string> = {}) {
  return fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(payload),
    cache: "no-store",
  });
}

class StepUpError extends Error {}

export function stepUpMessage(error: unknown, fallback: string) {
  return error instanceof StepUpError ? error.message : fallback;
}

function promptFailed(error: unknown): never {
  if (error instanceof Error && (error.name === "NotAllowedError" || error.name === "AbortError")) {
    throw new StepUpError("Passkey confirmation canceled or timed out. Nothing changed.");
  }
  throw new StepUpError("Could not complete the passkey prompt. Nothing changed.");
}

async function proofHeaders(response: Response) {
  const proof = (await response.json())?.proof;
  if (typeof proof !== "string" || !proof) throw new StepUpError("Confirmation was rejected. Nothing changed.");
  return { "x-regency-step-up": proof };
}

async function confirmation(intent: Intent) {
  const options = await post("/api/step-up/options", intent);
  if (!options.ok) throw new StepUpError("Could not start confirmation. Nothing changed.");
  const optionsJSON = await options.json();
  const response = await startAuthentication({ optionsJSON }).catch(promptFailed);
  const verified = await post("/api/step-up/verify", {
    action: intent.action, challenge: optionsJSON.challenge, response,
  });
  if (!verified.ok) throw new StepUpError("Could not verify your passkey. Nothing changed.");
  return proofHeaders(verified);
}

// Proofs stay in the initiating request flow. Another tab cannot pick one up.
export async function sendWithStepUp(
  intent: Intent,
  send: (headers: Record<string, string>) => Promise<Response>,
): Promise<Response> {
  // A lost reply may follow a committed action. Only a definite 428 permits another send.
  async function submit(headers: Record<string, string>) {
    try {
      return await send(headers);
    } catch {
      throw new StepUpError("The result is unknown. Check the current state before trying again.");
    }
  }
  const direct = await submit({});
  if (direct.status !== 428) return direct;

  const listed = await fetch("/api/passkeys", { cache: "no-store" }).catch(() => null);
  const keys = listed?.ok ? await listed.json().catch(() => null) : null;
  if (!Array.isArray(keys)) {
    throw new StepUpError("Could not check your passkeys. Nothing changed.");
  }

  let headers;
  if (keys.length || intent.action === "passkey.remove" || intent.action === "passkey.add") {
    headers = await confirmation(intent);
  } else {
    const minted = await post("/api/step-up/sign-in", intent);
    if (minted.status === 428) {
      window.location.assign("/signin?fresh=1");
      return minted;
    }
    if (!minted.ok) throw new StepUpError("Could not confirm this action. Nothing changed.");
    headers = await proofHeaders(minted);
  }
  const result = await submit(headers);
  if (result.status === 428) throw new StepUpError("Confirmation was rejected. Nothing changed.");
  return result;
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
  const response = await startRegistration({ optionsJSON }).catch(promptFailed);
  const stored = await post("/api/passkeys", { response, name, challenge: optionsJSON.challenge }, headers);
  if (!stored.ok) throw new Error("Registration failed.");
}
