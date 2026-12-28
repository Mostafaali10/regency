'use client';

import { useState } from 'react';
import { SealMark } from './mark';
import { WaitlistModal } from './waitlist-modal';
// The invite-code form from the sibling change under app/join. This is the one
// line to point at the real module; the page gives it no props and no state.
import { InviteCodeForm } from './join/invite-code-form';

/**
 * The landing page.
 *
 * Two entry points, both owned by components rather than by this file: the
 * waitlist dialog takes `open` and `onClose`, the invite-code form takes
 * nothing. The page only holds the one boolean the dialog needs to be opened
 * from three places.
 */
export default function LandingPage() {
  const [waitlistOpen, setWaitlistOpen] = useState(false);

  return (
    <main className="lp">
      <header className="lp-nav">
        <div className="lp-wrap lp-nav-inner">
          <a className="lp-brand" href="#top" aria-label="Regency">
            <SealMark id="nav" size={26} tone="accent" className="lp-mark" />
            Regency
          </a>
          <nav className="lp-nav-links">
            <a href="#how">How it works</a>
            <a href="#limits">What the beta enforces</a>
          </nav>
          <div className="lp-nav-actions">
            <a className="lp-ghost" href="#invite">
              I have an invitation
            </a>
            <button className="lp-btn lp-btn-primary lp-btn-sm" type="button" onClick={() => setWaitlistOpen(true)}>
              Join the waitlist
            </button>
          </div>
        </div>
      </header>

      <section className="lp-hero" id="top">
        <div className="lp-wrap lp-hero-grid">
          <div className="lp-hero-copy">
            <span className="lp-chip">
              <span className="lp-dot" />
              Invite-only beta &middot; Windows x64
            </span>
            <h1>Your AI client, working on your PC, under your rules.</h1>
            <p className="lp-prose">
              Regency is a small agent on your Windows machine. Point ChatGPT, Claude or any MCP
              client at it, and the client can read and write your files and run commands, but every
              write is approved on the PC itself. The server carries the request; it never gets the
              last word.
            </p>
            <div className="lp-hero-cta">
              <button className="lp-btn lp-btn-primary" type="button" onClick={() => setWaitlistOpen(true)}>
                Join the waitlist
              </button>
              <a className="lp-btn lp-btn-quiet" href="#invite">
                I have an invitation
              </a>
            </div>
            <div className="lp-hero-facts">
              <span>Two devices per account</span>
              <span className="lp-sep" />
              <span>Approval on the machine</span>
              <span className="lp-sep" />
              <span>Windows 10 and 11, x64</span>
            </div>
          </div>

          <div className="lp-card lp-approval" aria-label="The approval prompt, as it appears on the PC">
            <div className="lp-approval-bar">
              <SealMark id="app" size={20} tone="accent" className="lp-mark" />
              <span>Regency</span>
              <span className="lp-chip">
                <span className="lp-dot" />
                this PC
              </span>
            </div>
            <div className="lp-approval-body">
              <div className="lp-label">Approval required</div>
              <h3>Write a file</h3>
              <div className="lp-path">C:\Users\you\Documents\Q4 planning.txt</div>
              <p className="lp-why">
                This path is outside <b>Documents\Regency Data</b>, so the agent stops here and waits
                for a yes on this machine before anything is written.
              </p>
              <div className="lp-approval-actions">
                <span className="lp-btn lp-btn-primary">Approve once</span>
                <span className="lp-btn lp-btn-quiet">Deny</span>
              </div>
            </div>
            <p className="lp-approval-foot">
              Recorded either way: which tool ran, when, and what you chose. Not the file.
            </p>
          </div>
        </div>
      </section>

      <section className="lp-section" id="how">
        <div className="lp-wrap">
          <div className="lp-section-head">
            <div>
              <div className="lp-kicker">How it works</div>
              <h2>The AI asks. Your machine answers.</h2>
            </div>
            <p className="lp-section-note">
              The client decides what to do. The agent on your PC decides whether it happens.
            </p>
          </div>

          <div className="lp-steps">
            <article className="lp-card lp-step">
              <span className="lp-num">01</span>
              <h3>Install the agent</h3>
              <p>
                A small service on the Windows PC you want to reach. It runs with your rights, and it
                is the thing that enforces the folders and the scopes.
              </p>
            </article>
            <article className="lp-card lp-step">
              <span className="lp-num">02</span>
              <h3>Connect your client</h3>
              <p>
                Point ChatGPT, Claude or any MCP client at Regency. You approve the connection once, on
                a consent screen that lists the scopes it is asking for.
              </p>
            </article>
            <article className="lp-card lp-step">
              <span className="lp-num">03</span>
              <h3>Answer on the PC</h3>
              <p>
                A request that needs permission waits at the machine. Approve once or deny it, and the
                client gets an answer either way.
              </p>
            </article>
          </div>
        </div>
      </section>

      <section className="lp-section" id="limits">
        <div className="lp-wrap">
          <div className="lp-section-head">
            <div>
              <div className="lp-kicker">What the beta enforces</div>
              <h2>Six limits, and they are set in code.</h2>
            </div>
            <p className="lp-section-note">
              No customer counts here. These are the limits the beta is running with today.
            </p>
          </div>

          <div className="lp-limits">
            <article className="lp-limit">
              <div className="lp-label">Devices per account</div>
              <div className="lp-value">Two</div>
              <p className="lp-note">A hard cap. One account pairs two machines, and that is the ceiling.</p>
            </article>
            <article className="lp-limit">
              <div className="lp-label">Writes that need no answer</div>
              <div className="lp-value">Plain .txt, one folder</div>
              <p className="lp-note">
                New text files in Documents\Regency Data only, up to 256 files and 10 MiB.
              </p>
            </article>
            <article className="lp-limit">
              <div className="lp-label">Everything else</div>
              <div className="lp-value">A yes on the machine</div>
              <p className="lp-note">
                Writes anywhere else, deletes, commands and privileged actions all wait for you.
              </p>
            </article>
            <article className="lp-limit">
              <div className="lp-label">What is kept</div>
              <div className="lp-value">Metadata, not content</div>
              <p className="lp-note">
                The tool, the shape of its arguments, a hash of the call, your decision, the result and
                how long it took. No file contents, no command output, no screenshots.
              </p>
            </article>
            <article className="lp-limit">
              <div className="lp-label">Receipts</div>
              <div className="lp-value">24 hours</div>
              <p className="lp-note">An hourly job removes mutation receipts older than a day.</p>
            </article>
            <article className="lp-limit">
              <div className="lp-label">Revoking a machine</div>
              <div className="lp-value">One action</div>
              <p className="lp-note">Unlink it from your dashboard and its access is gone.</p>
            </article>
          </div>

          <p className="lp-limits-note">
            Allowed folders, the scopes and the device key are checked by the agent on the PC, so{' '}
            <b>a compromised server still cannot reach outside the folders you granted</b>. Inside them
            it can ask for a read, which is what the read scope is for, and every call is recorded.
          </p>
        </div>
      </section>

      <section className="lp-section">
        <div className="lp-wrap">
          <div className="lp-close">
            <div>
              <div className="lp-kicker">Invite-only beta</div>
              <h2>The beta is small on purpose.</h2>
              <p className="lp-prose">
                Access opens in batches while the device path is being proven. Join the waitlist, or
                sign in with the invitation you already have.
              </p>
              <button className="lp-btn lp-btn-primary" type="button" onClick={() => setWaitlistOpen(true)}>
                Join the waitlist
              </button>
            </div>

            <div className="lp-card lp-invite" id="invite">
              <h3>I have an invitation</h3>
              <p>Enter the code from your invitation email, then sign in with Google.</p>
              <InviteCodeForm />
            </div>
          </div>

          <footer className="lp-foot">
            <a className="lp-brand" href="#top">
              <SealMark id="foot" size={18} tone="accent" className="lp-mark" />
              Regency
            </a>
            <div className="lp-foot-links">
              <a href="#how">How it works</a>
              <a href="#limits">What the beta enforces</a>
              <a href="/download">Download</a>
              <a href="/privacy">Privacy</a>
              <a href="/terms">Terms</a>
            </div>
            <span className="lp-foot-right">&copy; 2026 Regency</span>
          </footer>
        </div>
      </section>

      <WaitlistModal open={waitlistOpen} onClose={() => setWaitlistOpen(false)} />
    </main>
  );
}
