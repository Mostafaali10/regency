import { SealMark } from '../mark';

export const metadata = {
  title: 'Regency: privacy',
  description: 'What Regency keeps, what it never keeps, and how to have it removed.',
};

/**
 * The privacy page, written from the schema rather than from good intentions.
 *
 * Every claim here is one the code can be checked against: `tool_calls` stores an argument shape
 * and a hash and no values, the request log carries a route template and never a URL or a body,
 * receipts are pruned at 24 hours, and the address columns hold an envelope (`lib/ip.ts`). If any
 * of that changes, this page is wrong and the change has to say so.
 */
export default function PrivacyPage() {
  return (
    <main className="doc">
      <div className="doc-mark">
        <SealMark id="privacy" size={30} />
      </div>
      <h1>Privacy</h1>
      <p className="muted">
        Regency carries actions from your AI client to your own Windows PC. The shortest honest
        version: your files, your commands and their output pass through the server and are not
        written down there.
      </p>

      <h2>What passes through and is not kept</h2>
      <div className="panel">
        <p className="muted">
          A tool call arrives, is checked, and is handed to the agent on your machine. The answer
          goes back the same way. Regency does not store file results, command output or screenshots.
          The call log records the tool&apos;s name, the shape of its
          arguments (which fields were given and of what type), and a hash of the whole call.
        </p>
      </div>

      <h2>What is kept</h2>
      <div className="panel">
        <ul className="muted">
          <li>
            When your client saves a task checkpoint, the server keeps the latest steps, status,
            notes and optional file path under your account. A device reservation stores the device
            and task identifiers until released. Keep sensitive information out of these fields.
          </li>
          <li>
            <strong>Your account:</strong> the name and email Google provides. The accounts table encrypts
            the email and stores a lookup hash. Better Auth stores the email in plain text in auth_user.email.
          </li>
          <li>
            <strong>Your machines:</strong> the name you gave a device, its public key, and which
            scopes you allowed on it.
          </li>
          <li>
            <strong>What happened:</strong> for each call, the tool, the shape and hash of its
            arguments, what you decided, whether it worked, how long it took, and the error code if
            it failed.
          </li>
          <li>
            <strong>Where it came from:</strong> the address a sign-in or a device event came from,
            stored sealed, so the table alone does not say where anyone was.
          </li>
          <li>
            <strong>Your sign-in:</strong> a hash of the session token, never the token, plus the
            browser string and when it was last used.
          </li>
          <li>
            <strong>Connections you approved:</strong> the client&apos;s name, the scopes you
            consented to, and hashes of the tokens it holds.
          </li>
        </ul>
      </div>

      <h2>Logs</h2>
      <div className="panel">
        <p className="muted">
          One line per request: the method, the route template (not the URL, so a code in a callback
          query string is never logged), the status, the duration and an id. A failure logs its code
          and error name. No request body, no tool arguments, no file paths.
        </p>
      </div>

      <h2>Who can see it</h2>
      <div className="panel">
        <p className="muted">
          You, in your dashboard, and the person operating this beta, who needs the audit trail to
          run it. It is not sold and it is not used to train anything. Regency does not read your
          disk: the agent enforces the folders and scopes you granted, and the server cannot widen
          them.
        </p>
      </div>

      <h2>How long</h2>
      <div className="panel">
        <p className="muted">
          An hourly job removes mutation receipts older than 24 hours. This limit does
          not apply to account records, audit history or backups.
        </p>
      </div>

      <h2>Removing it</h2>
      <div className="panel">
        <p className="muted">
          Unlinking revokes device access. Removing the account row deletes linked
          devices, calls and audit events. It does not itself erase the separate sign-in
          record, receipts or existing backups.
        </p>
      </div>

      <p className="muted">
        This page changes with the product. The terms page carries the version date.
      </p>

      <p>
        <a className="button secondary" href="/terms">
          Terms
        </a>{' '}
        <a className="button secondary" href="/">
          Back
        </a>
      </p>
    </main>
  );
}
