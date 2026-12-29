import { Copy } from './download/copy';
import { SealMark } from './mark';
import { WaitlistCta } from './waitlist-modal';
import { ClientIcon } from './icons';
import { Phone, Prompts, Session, Setup } from './playback';

const address = 'https://regencyx.me/mcp';
const config = JSON.stringify({ mcpServers: { regency: { url: address } } }, null, 2);
const geminiCommand = 'gemini mcp add --transport http regency ' + address;
// Each card links to the guide for that client. The three without a guide of their own point at
// the endpoint explanation, which is what a client that speaks remote MCP needs to know.
const clients = [
  ['ChatGPT', 'chatgpt'], ['Claude', 'claude'], ['Codex', 'endpoint'],
  ['Cursor', 'cursor'], ['Gemini CLI', 'gemini'], ['Grok Build', 'grok'],
  ['Antigravity', 'endpoint'], ['Instinct', 'endpoint'],
] as const;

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
      <details id="gemini"><summary>Set up Gemini CLI</summary>
        <p>In your project folder, run the following command in a terminal.</p>
        <pre>{geminiCommand}</pre><Copy label="Copy Gemini command" value={geminiCommand} />
        <p>Open Gemini CLI and run <code>/mcp auth regency</code>. Sign in, choose your PC and review permissions. Check the connection with <code>/mcp</code>.</p>
        <a href="https://geminicli.com/docs/tools/mcp-server/">Gemini CLI guide ↗</a>
      </details>
      <details id="grok"><summary>Set up Grok Build</summary>
        <p>Merge this entry into <code>.cursor/mcp.json</code> in your project. Keep any other servers you already have.</p>
        <pre>{config}</pre><Copy label="Copy Grok configuration" value={config} />
        <p>In Grok Build, open Customize → MCPs and select Regency. Complete browser authorization and choose your PC. If your version doesn’t offer OAuth, use another compatible client. Never paste credentials into the file.</p>
        <a href="https://docs.grok.com/build/agents-window/help/customization/mcp">Grok Build guide ↗</a>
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
      <Phone />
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
          <pre>16  <em>function</em> parseDate(input) {'{'}<br />17    <em>const</em> utc = input.trim()<br /><mark>18    return new Date(utc<span> + 'Z'</span>)</mark><br />19  {'}'}</pre>
          <div className="test-result"><del>× 1 test failed</del><span>✓ 24 tests passed</span></div>
        </div><h3>Code and projects</h3><p>Check a change and run your local tests.</p></article>
        <article className="tile"><div className="mini services">
          {['Web service','Worker','Database'].map((name,i) => <div key={name}>● {name}<svg viewBox="0 0 100 24" aria-hidden="true">
            <polyline points={['0,18 15,13 28,19 47,6 59,12 80,5 100,10','0,9 19,12 27,4 45,16 62,10 77,15 100,6','0,18 14,12 35,16 50,9 69,17 85,11 100,12'][i]} />
          </svg></div>)}
          <small>Sample response times · last minute</small>
        </div><h3>Services and logs</h3><p>Check a local service for recurring timeouts.</p></article>
        <article className="tile"><div className="mini disk">
          <div>Local disk · 100 GB <strong className="capacity" aria-label="77 percent used" /></div><div className="meter"><i /></div>
          <div>System <small>49 GB</small></div><div>Projects <small>28 GB</small></div><div>Old builds <small>18 GB → 0 GB</small></div>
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
        <div className="chapter-head"><span className="eyebrow">Clients</span><h2>Connect your AI client</h2><p>Choose a setup guide or check what your client needs.</p></div>
        <div className="clients">{clients.map(([name, id]) => <a className="tile" key={name} href={'#' + id}>
          <ClientIcon name={name} /><b>{name} ↗</b><small>Remote MCP</small>
        </a>)}
        </div>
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
      <div><strong>Product</strong><a href="/download">Windows agent</a><a href="/dashboard">Manage devices</a><a href="#install">Connect a client</a><a href="#session">Session demo</a></div>
      <div><strong>Resources</strong><a href="#setup">How it works</a><a href="#prompts">Prompt library</a><a href="#faq">FAQ</a><a href="https://github.com/Mostafaali10/regency">GitHub</a></div>
      <div><strong>Company</strong><a href="/api/health">Status</a><a href="/privacy">Privacy</a><a href="/terms">Terms</a></div>
    </footer>
  );
}
