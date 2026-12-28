import { SealMark } from './mark';

const guarantees = [
  {
    n: '1.',
    title: 'Approval happens on your device.',
    body: 'Your device can automatically create new plain .txt files directly in Documents/Regency Data within the 256-file and 10 MiB limits. Other writes, deletes, commands and privileged actions require your approval on the machine.',
  },
  {
    n: '2.',
    title: 'Your content is not stored on our servers.',
    body: 'A request passes through the server in memory on its way to your PC, and the answer comes back the same way. Nothing is written to disk: no file contents, no command output, no screenshots. What is kept is metadata: which tool ran, when, and what you decided.',
  },
  {
    n: '3.',
    title: 'The limits are enforced on the device.',
    body: 'Allowed folders, scopes and the device key are checked by the agent itself, not only by the server, so a compromised server cannot reach anything outside what you granted. Inside those folders it can still ask for a read, which is what the read scope is for; every call is recorded, and you can revoke the machine from your dashboard.',
  },
];

const files = [
  { name: 'summary.txt', size: '4 KB' },
  { name: 'notes.txt', size: '1 KB' },
  { name: 'Q4 planning.txt', size: '2 KB' },
];

const processes = [
  { name: 'excel.exe', state: 'running' },
  { name: 'chrome.exe', state: 'running' },
  { name: 'notepad.exe', state: 'idle' },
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
            <a href="#pricing">Pricing</a>
          </div>
          <div className="lp-nav-actions">
            <a className="lp-btn lp-btn-primary lp-btn-sm" href="/signin">
              Sign in
            </a>
          </div>
        </div>
      </nav>

      <section className="lp-hero">
        <div className="lp-glow" aria-hidden="true" />
        <div className="lp-wrap lp-hero-grid">
          <div>
            <span className="lp-eyebrow">
              <span className="lp-dot" />
              Windows device agent &middot; invite-only beta
            </span>
            <h1 className="lp-h1">
              Your AI client, working on your PC, under your <em>rules</em>.
            </h1>
            <p className="lp-sub">
              Regency lets your own AI client work on your Windows PC. You install a small agent,
              you connect the client, and the AI decides what to do. Regency only carries the action
              out.
            </p>
            <div className="lp-cta">
              <a className="lp-btn lp-btn-primary" href="/signin">
                Sign in
              </a>
              <a className="lp-btn lp-btn-ghost" href="#guarantees">
                See how it works
              </a>
            </div>
          </div>

          <div className="lp-figure">
            <div className="lp-clients">
              <div className="lp-client">ChatGPT</div>
              <div className="lp-client">Claude</div>
              <div className="lp-client">Cursor</div>
              <div className="lp-client">your client</div>
            </div>
            <div className="lp-bus" aria-hidden="true" />
            <div className="lp-pill">
              <span className="lp-dot" />
              connected &middot; device key verified
            </div>
            <div className="lp-mark">
              <SealMark id="hero" size={56} />
            </div>
            <div className="lp-stem" aria-hidden="true" />

            <div className="lp-app">
              <div className="lp-app-bar">
                <span>Regency</span>
                <span className="lp-app-state">
                  <span className="lp-live" />
                  on this device
                </span>
              </div>

              <div className="lp-pane">
                <div className="lp-pane-h">Files</div>
                <ul className="lp-rows">
                  {files.map((file) => (
                    <li key={file.name}>
                      <span>{file.name}</span>
                      <em>{file.size}</em>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="lp-pane">
                <div className="lp-pane-h">Terminal</div>
                <pre className="lp-term">
                  <b>$</b>
                  {` regency status
agent connected \u00b7 key verified
wrote Documents/Regency Data/summary.txt`}
                </pre>
              </div>

              <div className="lp-pane">
                <div className="lp-pane-h">Processes</div>
                <ul className="lp-rows">
                  {processes.map((process) => (
                    <li key={process.name}>
                      <span>{process.name}</span>
                      <em>{process.state}</em>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="lp-online">
                <span className="lp-live" />
                your computer, online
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

          <div className="lp-claims">
            {guarantees.map((item) => (
              <div className="lp-claim" key={item.title}>
                <h3>
                  <span className="lp-claim-num">{item.n}</span> {item.title}
                </h3>
                <p>{item.body}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="lp-price-sec" id="pricing">
        <div className="lp-wrap">
          <div className="lp-price-head">
            <div className="lp-kick">Pricing</div>
            <h2 className="lp-h2">Start on one machine. Add the rest when you need them.</h2>
          </div>

          <div className="lp-tiers">
            <div className="lp-tier">
              <div className="lp-tier-name">Solo</div>
              <div className="lp-amount">
                $0 <span>forever</span>
              </div>
              <p className="lp-tier-line">
                One PC, the whole agent, and the three guarantees unchanged.
              </p>
              <ul className="lp-check">
                <li>One device connected at a time</li>
                <li>Approval on your device</li>
                <li>Automatic writes limited to Documents/Regency Data</li>
                <li>Revoke the machine from your dashboard</li>
              </ul>
              <a className="lp-btn lp-btn-ghost" href="/signin">
                Sign in
              </a>
            </div>

            <div className="lp-tier lp-tier-pro">
              <div className="lp-tier-name">
                Team <span className="lp-tier-tag">Beta</span>
              </div>
              <div className="lp-amount">
                $12 <span>per user, per month</span>
              </div>
              <p className="lp-tier-line">
                Every machine in the team, one place to see what ran on them.
              </p>
              <ul className="lp-check">
                <li>Everything in Solo</li>
                <li>More than one device per person</li>
                <li>Activity history across the team</li>
                <li>Revoke any machine from anywhere</li>
                <li>Priority support</li>
              </ul>
              <a className="lp-btn lp-btn-primary" href="/signin">
                Start with Team
              </a>
            </div>
          </div>

          <p className="lp-note">
            Placeholder pricing for the invite-only beta. Every plan carries the three guarantees.
          </p>
        </div>
      </section>

      <section className="lp-close">
        <div className="lp-wrap lp-close-inner">
          <div className="lp-close-l">
            <SealMark id="close" size={40} />
            <div>
              <h2>The beta is invite-only.</h2>
              <p>While the device path is being proven, access opens in small batches.</p>
            </div>
          </div>
          <a className="lp-btn lp-btn-primary" href="/signin">
            Sign in
          </a>
        </div>
      </section>

      <footer className="lp-foot">
        <div className="lp-wrap lp-foot-inner">
          <a className="lp-foot-brand" href="/">
            <SealMark id="foot" size={18} />
            Regency
          </a>
          <span className="lp-foot-right">&copy; 2026 Regency</span>
        </div>
      </footer>
    </main>
  );
}
