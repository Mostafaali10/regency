import release from '../../agent-release.json';
import { Navigation } from '../landing';
import { Copy } from './copy';
import './download.css';

export const metadata = { title: 'Download Regency for Windows' };

export default function DownloadPage() {
  const file = `RegencyAgent-${release.version}-setup.exe`;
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
        <section id="installation">
          <div>
            <span className="eyebrow">Setup guide</span>
            <h2>Get connected</h2>
            <p>Already using Regency? Upgrades keep your configured server and pairing.</p>
          </div>
          <ol>
            <li>
              <h3>Verify the download</h3>
              <p>If your browser flags the installer as uncommon, choose <strong>Keep</strong> only if you trust the source. Open PowerShell in the download folder and run the command below.</p>
              <div className="terminal">
                <div className="copy-line">PowerShell<Copy label="Copy command" value={command} /></div>
                <code>{command}</code>
              </div>
              <p>Compare the full hash with the SHA-256 above, ignoring letter case. If it differs, delete the installer and stop.</p>
            </li>
            <li>
              <h3>Install the agent</h3>
              <p>Run the installer. It installs for the current user, adds a Start Menu entry and starts the agent in the notification area. It asks for no administrator rights.</p>
              <details>
                <summary>What if SmartScreen blocks the installer?</summary>
                <p>The installer is unsigned. If you see <strong>Windows protected your PC</strong>, confirm you trust the release and verified the hash before selecting <strong>More info</strong>, then <strong>Run anyway</strong>. If your organization blocks installation, contact your administrator.</p>
              </details>
              <p>Upgrading is the same installer. It stops the running agent first, then starts the new version, so there is nothing to close by hand.</p>
            </li>
            <li>
              <h3>Get a pairing code</h3>
              <p>Open your dashboard and sign in, then press <strong>Add a device</strong>. It shows eight characters, like <code>ABCD-2345</code>. The code works once and expires in ten minutes.</p>
              <p>Approving the device will ask you to confirm. If you have a passkey it asks for that; if you do not, it asks you to sign in again, and that sign-in is the confirmation. A passkey is recommended, not required.</p>
              <a className="button secondary" href="/dashboard">Go to your dashboard →</a>
            </li>
            <li>
              <h3>Link this PC</h3>
              <p>Right-click the Regency icon in the notification area and choose <strong>Link this PC</strong>. Type the code, press <strong>Continue</strong>, check that the account it shows is yours, then press <strong>Link this PC</strong>. Nothing is linked before you confirm on this machine.</p>
            </li>
            <li>
              <h3>Approve the device</h3>
              <p>Back in the dashboard the machine appears as pending. Press <strong>Approve this device</strong> and confirm, with your passkey or by signing in again. The icon in the notification area then reads <code>Connected - you@example.com</code>.</p>
            </li>
            <li>
              <h3>Check it any time</h3>
              <p>Right-click the icon and choose <strong>Device manager</strong>. It shows whether the agent is running and connected, which device and account it is, and lets you start it, stop it or update it.</p>
            </li>
          </ol>
        </section>
      </main>
    </>
  );
}
