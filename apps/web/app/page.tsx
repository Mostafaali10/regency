import { SealMark } from './mark';

const guarantees = [
  {
    n: '01',
    title: 'Approval happens on your device.',
    body: 'Your device can automatically create new plain .txt files directly in Documents/Regency Data within the 256-file and 10 MiB limits. Other writes, deletes, commands and privileged actions require your approval on the machine.',
  },
  {
    n: '02',
    title: 'Your content is not stored on our servers.',
    body: 'A request passes through the server in memory on its way to your PC, and the answer comes back the same way. Nothing is written to disk: no file contents, no command output, no screenshots. What is kept is metadata: which tool ran, when, and what you decided.',
  },
  {
    n: '03',
    title: 'The limits are enforced on the device.',
    body: 'Allowed folders, scopes and the device key are checked by the agent itself, not only by the server, so a compromised server cannot reach anything outside what you granted. Inside those folders it can still ask for a read, which is what the read scope is for; every call is recorded, and you can revoke the machine from your dashboard.',
  },
];

const limits = [
  { k: 'Allowed folder', v: 'Documents\\Regency Data' },
  { k: 'Automatic writes', v: '.txt · 256 files · 10 MiB', ok: true },
  { k: 'Writes elsewhere', v: 'Your approval' },
  { k: 'Commands', v: 'Your approval' },
  { k: 'Deletes', v: 'Your approval' },
];

export default function LandingPage() {
  return (
    <main className="lp">
      <nav className="lp-nav">
        <div className="lp-wrap lp-nav-inner">
          <a className="lp-brand" href="/">
            <SealMark id="nav" size={26} />
            Regency
          </a>
          <div className="lp-nav-links">
            <a href="#guarantees">How it works</a>
          </div>
          <div className="lp-nav-actions">
            <a className="lp-btn lp-btn-primary" href="/signin">
              Sign in
            </a>
          </div>
        </div>
      </nav>

      <section className="lp-hero">
        <div className="lp-glow" aria-hidden="true" />

        <div className="lp-wrap">
          <span className="lp-eyebrow">
            <span className="lp-dot" />
            Windows device agent &middot; invite-only beta
          </span>

          <h1 className="lp-h1">
            Your AI client, working on your PC, under your <em>rules</em>.
          </h1>

          <p className="lp-sub">
            Install a small agent. Connect the client you already use. The AI decides what to do,
            Regency carries it out, and your device enforces the limits.
          </p>

          <div className="lp-cta">
            <a className="lp-btn lp-btn-primary" href="/signin">
              Sign in
            </a>
            <a className="lp-btn lp-btn-ghost" href="#guarantees">
              See how it works
            </a>
          </div>

          <p className="lp-under">Invite-only beta &middot; Windows desktop app</p>

          <div className="lp-stage">
            <div className="lp-app">
              <div className="lp-app-bar">
                <SealMark id="app" size={16} tone="light" />
                <span>Regency</span>
                <span className="lp-app-state">
                  <span className="lp-dot" />
                  connected &middot; device key verified
                </span>
              </div>

              <div className="lp-app-body">
                <div className="lp-req">
                  <div className="lp-tag">Approval required</div>
                  <h3>Write a file</h3>
                  <div className="lp-path">C:\Users\mostafa\Documents\Q4 planning.txt</div>
                  <p className="lp-why">
                    This path is outside <b>Documents\Regency Data</b>, so the agent stops and asks
                    on this machine before anything is written.
                  </p>
                  <div className="lp-acts" aria-hidden="true">
                    <span className="lp-btn lp-btn-primary">Approve once</span>
                    <span className="lp-btn lp-btn-ghost">Deny</span>
                  </div>
                  <div className="lp-rec">
                    Recorded either way: which tool ran, when, and what you chose. Not the file.
                  </div>
                </div>

                <div className="lp-scope">
                  <div className="lp-scope-h">Limits on this device</div>
                  {limits.map((row) => (
                    <div className="lp-row" key={row.k}>
                      <span className="lp-row-k">{row.k}</span>
                      <span className={row.ok ? 'lp-row-v is-ok' : 'lp-row-v'}>{row.v}</span>
                    </div>
                  ))}
                  <div className="lp-scope-foot">
                    Checked by the agent on this machine, not only by the server.
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section className="lp-guar" id="guarantees">
        <div className="lp-wrap">
          <div className="lp-guar-head">
            <div>
              <div className="lp-kick">Three guarantees</div>
              <h2 className="lp-h2">The limits live where your files live.</h2>
            </div>
            <p className="lp-guar-note">
              Checked by the agent on your machine, and by the server as a second check.
            </p>
          </div>

          <div className="lp-cols">
            {guarantees.map((item) => (
              <div className="lp-col" key={item.title}>
                <div className="lp-num">{item.n}</div>
                <h4>{item.title}</h4>
                <p>{item.body}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <div className="lp-wrap">
        <div className="lp-close">
          <div className="lp-close-l">
            <SealMark id="close" size={40} />
            <div>
              <h3>The beta is invite-only.</h3>
              <p>While the device path is being proven, access opens in small batches.</p>
            </div>
          </div>
          <a className="lp-btn lp-btn-primary" href="/signin">
            Sign in
          </a>
        </div>
      </div>

      <footer className="lp-foot">
        <div className="lp-wrap lp-foot-inner">
          <a className="lp-foot-brand" href="/">
            <SealMark id="foot" size={17} />
            Regency
          </a>
          <span className="lp-foot-right">&copy; 2026 Regency</span>
        </div>
      </footer>
    </main>
  );
}
