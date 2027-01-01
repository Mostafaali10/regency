import { SealMark } from '../mark';

export const metadata = {
  title: 'Regency: terms',
  description: 'The terms of the Regency beta, including what it costs while it is one.',
};

export default function TermsPage() {
  return (
    <main className="doc">
      <div className="doc-mark">
        <SealMark id="terms" size={30} />
      </div>
      <h1>Terms</h1>
      <p className="muted">Beta terms, version 2026-12-26.</p>

      <h2>What Regency is</h2>
      <div className="panel">
        <p className="muted">
          Regency is a control layer between an AI client you choose and a Windows PC you own. The
          AI decides what to do; Regency carries the action out on your machine, and only when the
          access you granted allows it. Regency is not the AI, and it does not choose what your
          assistant asks for.
        </p>
      </div>

      <h2>What it costs during the beta</h2>
      <div className="panel">
        <p className="muted">
          Nothing. The beta is free and there is no card on file to charge. If Regency becomes a
          paid service, the price is announced first, and nothing is charged until you agree to it
          on this account. Accepting these terms is not accepting a future price.
        </p>
      </div>

      <h2>Your side of it</h2>
      <div className="panel">
        <ul className="muted">
          <li>Use it on machines you own or are allowed to control.</li>
          <li>
            Decide what each client may do before you connect it. A write, a delete or a command runs
            because you granted that client access to that machine, not because someone clicked at
            the keyboard.
          </li>
          <li>Keep the machine and its Windows account safe: the agent runs with your rights.</li>
          <li>
            Do not use it to break the law, to reach someone else&apos;s machine, or to attack a
            service.
          </li>
        </ul>
      </div>

      <h2>What you can expect from the beta</h2>
      <div className="panel">
        <p className="muted">
          A beta breaks sometimes. Features change, an update can need a re-pair, and there is no
          uptime promise. When something is wrong, tell us and it gets fixed; the audit trail exists
          so we can see what happened. An account that abuses or attacks the service can be paused,
          and the machine it came from unlinked.
        </p>
      </div>

      <h2>Your content</h2>
      <div className="panel">
        <p className="muted">
          Your files stay yours. Regency claims no licence over them, does not read them on the
          server, and does not keep them there. The privacy page lists exactly what is stored.
        </p>
      </div>

      <h2>Stopping</h2>
      <div className="panel">
        <p className="muted">
          Unlinking revokes access. Removing the account row deletes linked devices,
          calls and audit events. The separate sign-in record contains your email in plain text.
          Backups are separate. An hourly job removes mutation receipts older than 24 hours.
        </p>
      </div>

      <h2>Changes to these terms</h2>
      <div className="panel">
        <p className="muted">
          These terms change with the product. The version date at the top is the one that applies,
          and a change that costs money or widens what is stored is announced before it takes
          effect.
        </p>
      </div>

      <p>
        <a className="button secondary" href="/privacy">
          Privacy
        </a>{' '}
        <a className="button secondary" href="/">
          Back
        </a>
      </p>
    </main>
  );
}
