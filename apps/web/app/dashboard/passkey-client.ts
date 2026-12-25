import { startAuthentication, startRegistration } from "@simplewebauthn/browser";

/** The four actions the server will ask a passkey about. */
export type StepUpAction = "device.add" | "device.scopes" | "device.revoke" | "audit.export";

/**
 * The browser half of a step-up: ask the server for a challenge, let the authenticator sign it,
 * hand the signature back. Nothing here decides anything; the server does, and this only carries
 * the proof that a person was present.
 *
 * Returns false when the account has no passkey yet, which is the server saying the gate is open
 * and there is nothing to confirm with.
 */
export async function confirmWithPasskey(action: StepUpAction): Promise<boolean> {
  const options = await fetch("/api/step-up/options", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action }),
    cache: "no-store",
  });

  if (options.status === 409) return false;
  if (!options.ok) throw new Error(String(options.status));

  const optionsJSON = await options.json();
  const response = await startAuthentication({ optionsJSON });

  const verified = await fetch("/api/step-up/verify", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action, response }),
  });

  return verified.ok;
}

/**
 * Send a request that may come back asking to be confirmed.
 *
 * The caller passes a function rather than a request, because the body has to be built twice: once
 * for the attempt that is refused and once for the retry after the passkey. A 428 is the only
 * status that means "confirm and try again", so anything else is returned as it came.
 */
export async function sendWithStepUp(
  action: StepUpAction,
  send: () => Promise<Response>,
): Promise<Response> {
  const first = await send();
  if (first.status !== 428) return first;

  const confirmed = await confirmWithPasskey(action);
  if (!confirmed) return first;

  return send();
}

/** Enrol this browser's authenticator as a passkey for the account. */
export async function enrolPasskey(name: string): Promise<void> {
  const options = await fetch("/api/passkeys/options", { method: "POST", cache: "no-store" });
  if (!options.ok) throw new Error(String(options.status));

  const optionsJSON = await options.json();
  const response = await startRegistration({ optionsJSON });

  const stored = await fetch("/api/passkeys", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ response, name }),
  });
  if (!stored.ok) throw new Error(String(stored.status));
}