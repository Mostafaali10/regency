import release from '../../agent-release.json';
import { Navigation } from '../landing';
import { Copy } from './copy';
import './download.css';

export const metadata = { title: 'Download Regency for Windows' };

export default function DownloadPage() {
  const file = `RegencyAgent-${release.version}-win-x64.zip`;
  const url = `https://github.com/Mostafaali10/regency/releases/download/agent-v${release.version}/${file}`;
  const command = `Get-FileHash .\\${file} -Algorithm SHA256`;

  return (
    <>
      <Navigation download />
      <main id="main" className="download">
        <section className="release">
          <div>
            <span className="eyebrow"><i /> Private beta</span>
            <h1>Regency for Windows</h1>
            <p>Install the agent on the PC you want to connect to your AI client. You’ll need an invitation to link it.</p>
            <div className="row">
              <a className="button" href={url}>
                <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M10 2v11m-5-5 5 5 5-5M3 13v4h14v-4" />
                </svg>
                Download for Windows
              </a>
              <a className="quiet" href="#installation">Installation guide ↓</a>
            </div>
          </div>
          <aside aria-label="Release details">
            <div className="package">
              <svg width="32" height="32" viewBox="0 0 32 32" fill="currentColor" aria-hidden="true">
                <path d="M1 1h14v14H1zM17 1h14v14H17zM1 17h14v14H1zM17 17h14v14H17z" />
              </svg>
              <div><strong>Windows x64</strong><small>{file}</small></div>
              <span>v{release.version}</span>
            </div>
            <div className="copy-line">SHA-256<Copy label="Copy checksum" value={release.sha256} /></div>
            <code>{release.sha256}</code>
          </aside>
        </section>
        <div className="warning">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 3 2 21h20zM12 9v6m0 2v1" />
          </svg>
          <div><strong>This build is unsigned.</strong> Windows may show “Unknown publisher”. Only continue if you trust the release and the checksum matches.</div>
        </div>
        <section id="installation">
          <div>
            <span className="eyebrow">Setup guide</span>
            <h2>Get connected</h2>
            <p>Already using Regency? Upgrades keep your configured server and pairing.</p>
          </div>
          <ol>
            <li>
              <h3>Verify the download</h3>
              <p>If your browser flags the ZIP as uncommon, choose <strong>Keep</strong> only if you trust the source. Open PowerShell in the download folder and run this command.</p>
              <div className="terminal">
                <div className="copy-line">PowerShell<Copy label="Copy command" value={command} /></div>
                <code>{command}</code>
              </div>
              <p>Compare the full hash with the SHA-256 above, ignoring letter case. If it differs, delete the ZIP and stop.</p>
            </li>
            <li>
              <h3>Install the agent</h3>
              <p>Right click the ZIP and choose <strong>Extract All</strong>. Open <code>install.cmd</code> in the extracted folder. Keep the other files beside it.</p>
              <details>
                <summary>What if SmartScreen blocks the installer?</summary>
                <p>If you see <strong>Windows protected your PC</strong>, confirm you trust the release and verified the hash before selecting <strong>More info</strong>, then <strong>Run anyway</strong>. If your organization blocks installation, contact your administrator.</p>
              </details>
            </li>
            <li>
              <h3>Link your PC</h3>
              <p>Open the Regency shield in the Windows notification area and choose <strong>Link this PC</strong>. Sign in with your invited account and confirm on this PC. Approve the device with your passkey in the dashboard.</p>
              <p>New installations connect to <code>https://regencyx.me</code>.</p>
              <a className="button secondary" href="/dashboard">Go to your dashboard ↗</a>
            </li>
          </ol>
        </section>
      </main>
    </>
  );
}
