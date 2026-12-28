import release from '../../agent-release.json';

import { SealMark } from '../mark';

export const metadata = { title: 'Download Regency for Windows' };

export default function DownloadPage() {
  const file = `RegencyAgent-${release.version}-win-x64.zip`;
  const url = `https://github.com/Mostafaali10/regency/releases/download/agent-v${release.version}/${file}`;

  return (
    <main className="doc">
      <div className="doc-mark">
        <SealMark id="download" size={30} />
      </div>
      <h1>Regency for Windows</h1>
      <p className="muted">Windows x64 · Version {release.version} · Invite-only beta</p>
      <div className="panel">
        <p>
          <strong>This build is unsigned.</strong> Windows may show Unknown publisher.
          Only continue if you trust this release and the checksum matches.
        </p>
        <a className="button" href={url}>Download Windows agent (.zip)</a>
        <h2>SHA-256</h2>
        <code style={{ overflowWrap: 'anywhere' }}>{release.sha256}</code>
      </div>

      <h2>1. Check the download</h2>
      <p>
        If your browser warns that this file is uncommon, choose <strong>Keep</strong>
        {' '}for this ZIP. In the folder containing the download, open PowerShell and run
      </p>
      <p><code style={{ overflowWrap: 'anywhere' }}>Get-FileHash .\\{file} -Algorithm SHA256</code></p>
      <p>Compare the full hash above, ignoring letter case. If it differs, delete the ZIP and stop.</p>

      <h2>2. Install for your Windows account</h2>
      <p>
        Right-click the ZIP, select <strong>Extract All</strong>, then open <code>install.cmd</code>
        {' '}inside the extracted folder. Keep the other files beside it.
      </p>
      <p>
        If Microsoft Defender SmartScreen shows <strong>Windows protected your PC</strong>,
        select <strong>More info</strong>, then <strong>Run anyway</strong>.
        If your organization blocks the installation, contact your administrator.
      </p>
      <p className="muted">
        New installations connect to https://regencyx.me. Upgrades keep your configured server and pairing.
      </p>

      <h2>3. Link your PC</h2>
      <p>
        Choose <strong>Link this PC</strong> from the Regency shield in the Windows notification area.
        Sign in with your invited account, confirm on this PC, then approve the device
        with your passkey on the dashboard.
      </p>
      <a href="/dashboard">Go to your dashboard</a>
    </main>
  );
}
