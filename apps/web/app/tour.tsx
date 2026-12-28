import { Copy } from './download/copy';
import { SealMark } from './mark';
import { WaitlistCta } from './waitlist-modal';
import { Prompts, Session, Setup } from './playback';

const address = 'https://regencyx.me/mcp';
const config = JSON.stringify({ mcpServers: { regency: { url: address } } }, null, 2);
const clients = ['ChatGPT', 'Claude Web', 'Claude Desktop', 'Cursor'];

function ClientIcon({name}: {name: string}) {
  return (
    <span className="client-icon" aria-hidden="true">
      <svg width="32" height="32" viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="2">
        {name.startsWith('Claude') ? Array.from({length:14}, (_,i) =>
          <path key={i} transform={`rotate(${i*360/14} 16 16)`} d="M16 16 15 3" strokeLinecap="round" />)
          : name === 'Cursor' ? <path d="M16 2 29 9v14l-13 7L3 23V9z M3 9l13 7v14 M16 16l13-7 M3 9l26 14" />
          : Array.from({length:6}, (_,i) =>
            <path key={i} transform={`rotate(${i*60} 16 16)`} d="M11 14V9a6 6 0 0 1 11-3l4 7-10 6" />)}
      </svg>
    </span>
  );
}

function Install() {
  return (
    <section id="install" className="chapter reveal">
      <div className="chapter-head">
        <span className="eyebrow">Connect</span>
        <h2>Install it where you chat</h2>
        <p><a href="/download">Install the Windows agent</a> and link your PC first. Then add Regency to your client.</p>
      </div>
      <div className="install-pair">
        {['ChatGPT', 'Claude'].map(name => <article key={name} id={name.toLowerCase()} className="tile">
          <h3><ClientIcon name={name} />{name}</h3>
          <p>{name === 'ChatGPT' ? 'Open Settings → Apps. If available, enable Developer mode under Advanced settings, then select Create app.' : 'Open Settings → Connectors → Add custom connector. Name the connector Regency.'}</p>
          <ul>
            <li>Paste the MCP address below.</li>
            <li>Sign in with the account linked to your PC.</li>
            <li>Choose a device and review its permissions.</li>
          </ul>
          <code>{address}</code>
          <Copy label={'Copy address for ' + name} value={address} />
        </article>)}
      </div>
      <details id="cursor"><summary>Using Cursor?</summary>
        <p>Merge this entry into <code>.cursor/mcp.json</code>, enable Regency and complete sign in.</p>
        <pre>{config}</pre><Copy label="Copy configuration" value={config} />
      </details>
      <details id="endpoint"><summary>What is the MCP endpoint?</summary>
        <p>MCP lets a client discover tools and request actions. Add <code>{address}</code> to a client that supports remote MCP and OAuth. Availability depends on your plan and workspace settings.</p>
      </details>
    </section>
  );
}

function Remote() {
  return (
    <section className="chapter duo reveal" id="remote">
      <div><span className="eyebrow">Remote MCP</span><h2>Your Windows PC,<br />wherever you chat</h2>
        <ul className="benefits">
          <li><b>Work with your own files</b>Choose the folders the agent can reach.</li>
          <li><b>Ask from your phone</b>Use a mobile client with your connector enabled.</li>
          <li><b>Keep control on the PC</b>Commands wait for approval on that machine.</li>
          <li><b>Stop access anywhere</b>Pause requests across your devices from the dashboard.</li>
        </ul>
        <div className="row"><a href="/download" className="button">Get the agent ↓</a><a href="/dashboard">Manage devices ↗</a></div>
      </div>
      <div className="remote-art" aria-label="Simulated mobile conversation">
        <div className="phone">
          <small>9:41 · 5G</small>
          <b>Project files</b>
          <p className="bubble">List the reports in my project folder.</p>
          <div className="reply">I found two reports.<br /><br />▤ April.txt<br />▤ May.txt</div>
          <div className="composer"><span>List the reports</span> ↑</div>
          <div className="keys">{'QWERTYUIOPASDFGHJKLZXCVBNM'.split('').map(c => <span key={c}>{c}</span>)}</div>
        </div>
        {['Studio PC','Home PC','Laptop'].map(label => <div className="device-tag" key={label}>{label}<small>● Online</small></div>)}
        <small>Example devices</small>
      </div>
    </section>
  );
}

function Examples() {
  return (
    <section id="examples" className="chapter reveal">
      <div className="chapter-head"><span className="eyebrow">Examples</span><h2>What people use it for</h2>
        <p>Four example tasks on Windows, from finding a file to checking a build.</p></div>
      <div className="bento">
        <article className="tile"><div className="files mini">
          <div>⌕ <span>invoice march</span></div>
          {['Invoice_March.pdf','IMG_2198.jpg','Report_final.docx','Export_Q3.csv'].map((file,i) =>
            <div key={file}>▤ {file}<small>{['Finance','Photos','Reports','Data'][i]}</small></div>)}
        </div><h3>Files and documents</h3><p>Find an invoice or sort downloads into folders.</p></article>
        <article className="tile"><div className="editor mini">
          <small>date.ts   date.test.ts</small>
          <pre>{'16  function parseDate(input) {\n17    const utc = input.trim()'}<br /><mark>18    return new Date(utc)</mark>{'\n19  }'}</pre>
          <span>✓ 24 tests passed</span>
        </div><h3>Code and projects</h3><p>Check a change and run your local tests.</p></article>
        <article className="tile"><div className="mini services">
          {['Web service','Worker','Database'].map((name,i) => <div key={name}>● {name}<svg viewBox="0 0 100 24" aria-hidden="true">
            <polyline points={['0,18 15,13 28,19 47,6 59,12 80,5 100,10','0,9 19,12 27,4 45,16 62,10 77,15 100,6','0,18 14,12 35,16 50,9 69,17 85,11 100,12'][i]} />
          </svg></div>)}
          <small>Sample response times · last minute</small>
        </div><h3>Services and logs</h3><p>Check a local service for recurring timeouts.</p></article>
        <article className="tile"><div className="mini disk">
          <div>Local disk (C:) <strong className="capacity" aria-label="77 percent used" /></div><div className="meter"><i /></div>
          <div>Builds  12 GB</div><div>Archives  4 GB</div>
        </div><h3>Troubleshooting</h3><p>Identify large archives before approving a cleanup.</p></article>
      </div>
    </section>
  );
}

export function Tour() {
  return (
    <>
      <Session /><Install /><Remote /><Examples /><Setup /><Prompts />
      <section id="clients" className="chapter reveal">
        <div className="chapter-head"><span className="eyebrow">Clients</span><h2>Works with your AI client</h2><p>Choose a setup guide for your client.</p></div>
        <div className="clients">{clients.map(name => <a className="tile" key={name} href={name.startsWith('Claude') ? '#claude' : name === 'Cursor' ? '#cursor' : '#chatgpt'}>
          <ClientIcon name={name} /><b>{name} ↗</b><small>Remote MCP</small>
        </a>)}</div>
      </section>
      <section className="chapter reveal" id="security">
        <div className="chapter-head"><span className="eyebrow">Security</span><h2>You set the limits</h2></div>
        <div className="facts">
          <div><b>On your PC</b>Approve commands, replacements and deletions locally.</div>
          <div><b>In your account</b>Limit access separately for each device and client.</div>
          <div><b>In the audit trail</b>Review tool names and outcomes. Regency stores no command output.</div>
        </div>
      </section>
      <section className="chapter reveal" id="access">
        <div className="chapter-head"><span className="eyebrow">Private beta</span><h2>Get access to Regency</h2></div>
        <div className="install-pair">
          <article className="tile"><h3>Request an invitation</h3><p>Leave your email and we’ll contact you when a place opens.</p><WaitlistCta /></article>
          <article className="tile"><h3>Already invited?</h3><p>Enter your code, then sign in with Google to link your PC.</p><a className="button secondary" href="/join">Use invitation →</a></article>
        </div>
      </section>
    </>
  );
}

export function Footer() {
  return (
    <footer className="site-footer">
      <div><a className="brand" href="/"><SealMark id="footer" />Regency</a><p>Connect your AI client to Windows.</p></div>
      <div><strong>Product</strong><a href="/download">Windows agent</a><a href="/dashboard">Manage devices</a><a href="#install">Connect a client</a></div>
      <div><strong>Resources</strong><a href="#prompts">Prompt library</a><a href="#faq">FAQ</a><a href="https://github.com/Mostafaali10/regency">GitHub</a></div>
      <div><strong>Company</strong><a href="/api/health">Status</a><a href="/privacy">Privacy</a><a href="/terms">Terms</a></div>
    </footer>
  );
}
