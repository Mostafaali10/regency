import { SealMark } from './mark';
import { WaitlistCta } from './waitlist-modal';
import { ConnectionGraphic, Navigation, Reveal } from './landing';

const features = [
  ['M4 5h16v12H4z M9 21h6 M12 17v4', 'Your own PC', 'Work with real files in folders you choose on Windows.'],
  ['M12 2 3 6v5q0 7 9 11 9-4 9-11V6z M8 12l3 3 5-6', 'Local approval', 'Review commands and file replacements on the PC before they run.'],
  ['M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M9 9v6 M15 9v6', 'One stop switch', 'Pause new requests across all your devices from the dashboard.'],
];

const questions = [
  ['Which AI clients can I use?', 'Use a client that supports remote MCP servers and OAuth, such as Claude. Add Regency as a custom connector and choose the device it can reach.'],
  ['What needs my approval?', 'Commands, deletions, replacements and ordinary file creation need approval on the PC. Permitted reads can run without a prompt. Only new plain text .txt files directly inside Documents › Regency Data can be created automatically, within a limit of 256 files and 10 MiB.'],
  ['Can my AI see every folder?', 'No. The agent enforces your allowed folders on the PC. You can narrow access for a device or a connected client in the dashboard.'],
  ['What does Regency store?', 'The service keeps account information and activity metadata such as the tool name, time and outcome. File contents and command output pass through to your AI client without being stored by Regency. Your client has its own data policy.'],
  ['What if my computer is offline?', 'The request cannot run. Bring the PC online, check that the agent is running and review recent activity before asking again.'],
  ['How do I stop access?', 'Use Stop everything on the dashboard to block new requests across your account. You can also revoke a single client or device. Resuming access requires a passkey.'],
];

export default function Home() {
  return (
    <>
      <Navigation />
      <main className="landing" id="main">
        <section className="hero">
          <div className="intro">
            <span className="eyebrow"><i /> Private beta</span>
            <h1 className="heading-1">Your AI on Windows.<br />You call the shots.</h1>
            <p>Connect your AI client to your Windows PC with Regency. Choose what it can access and review sensitive actions right on your machine.</p>
            <div className="row"><WaitlistCta /><a className="quiet" href="/join">I have an invitation <span aria-hidden="true">↗</span></a></div>
          </div>
          <ConnectionGraphic />
        </section>
        <section className="features" aria-label="Controls">
          {features.map(([path, title, body]) => (
            <article key={title}>
              <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={path} /></svg>
              <h2 className="title-2">{title}</h2><p>{body}</p>
            </article>
          ))}
        </section>
        <Reveal />
        <section id="setup" className="split reveal">
          <div><span className="eyebrow">How it works</span><h2 className="heading-2">From first sign in<br />to first request.</h2></div>
          <ol className="steps">
            <li><h3>Secure your account</h3>Sign in with Google using your invitation. Add a passkey to confirm new devices.</li>
            <li><h3>Link your PC</h3><a href="/download">Install the Windows agent</a>, choose Link this PC, then approve the device in your dashboard.</li>
            <li><h3>Connect your AI</h3>Add the Regency MCP address to your client. Select the PC and permissions, then ask your AI to list an allowed folder.</li>
          </ol>
        </section>
        <section id="faq" className="split reveal">
          <div><span className="eyebrow">FAQ</span><h2 className="heading-2">Common questions</h2></div>
          <div>{questions.map(([title, text]) => <details key={title}><summary>{title}</summary><p>{text}</p></details>)}</div>
        </section>
        <section className="closing reveal">
          <SealMark size={48} id="end" />
          <h2 className="heading-2">Bring your AI to your PC.</h2>
          <WaitlistCta />
        </section>
      </main>
      <footer className="foot"><a href="/">Regency</a><a href="/download">Download</a><a href="/privacy">Privacy</a><a href="/terms">Terms</a></footer>
    </>
  );
}
