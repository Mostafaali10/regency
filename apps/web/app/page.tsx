import { Tour, Footer } from './tour';
import './tour.css';
import { SealMark } from './mark';
import { WaitlistCta } from './waitlist-modal';
import { ConnectionGraphic, Navigation, Reveal } from './landing';

const features = [
  ['M4 5h16v12H4z M9 21h6 M12 17v4', 'Your own PC', 'Work with real files in folders you choose on Windows.'],
  ['M12 2 3 6v5q0 7 9 11 9-4 9-11V6z M8 12l3 3 5-6', 'Every action recorded', 'Each request is logged with its tool, time and outcome. The PC journals every change and refuses to repeat one.'],
  ['M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M9 9v6 M15 9v6', 'One stop switch', 'Pause new requests across all your devices from the dashboard.'],
];

const questions = [
  ['Which AI clients can I use?', 'Use a client that supports remote MCP servers and OAuth, such as Claude. Add Regency as a custom connector and choose the device it can reach.'],
  ['What can my AI do on the PC?', 'Only what the client asked for, what you consented to for that device and what that device grants, and only inside the folders the agent may reach. A write, a delete or a command runs without a prompt on the PC; each one is recorded with its tool, time and outcome.'],
  ['Can my AI see every folder?', 'No. The agent enforces your allowed folders on the PC. You can narrow access for a device or a connected client in the dashboard.'],
  ['What does Regency store?', 'The service keeps account information and activity metadata such as the tool name, time and outcome. File contents and command output pass through to your AI client without being stored by Regency. Your client has its own data policy.'],
  ['What if my computer is offline?', 'The request cannot run. Bring the PC online, check that the agent is running and review recent activity before asking again.'],
  ['How do I stop access?', 'Use Stop everything on the dashboard to block new requests across your account. You can also revoke a single client or device. If you have a passkey, use it to resume access.'],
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
            <p>Connect your AI client to your Windows PC with Regency. Choose what it can access, and stop it from the dashboard whenever you want.</p>
            <div className="row"><WaitlistCta /><a className="button secondary" href="/dashboard">Manage devices</a></div>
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
        <Tour />
        <Reveal />
        <section id="faq" className="split reveal">
          <div><span className="eyebrow">FAQ</span><h2 className="heading-2">Common questions</h2></div>
          <div>{questions.map(([title, text]) => <details key={title}><summary>{title}</summary><p>{text}</p></details>)}</div>
        </section>
        <section className="closing reveal">
          <SealMark size={48} id="end" />
          <h2 className="heading-2">Bring your AI to your PC.</h2>
          <div className="row"><WaitlistCta /><a className="button secondary" href="/dashboard">Manage devices</a></div>
        </section>
      </main>
      <Footer />
    </>
  );
}
