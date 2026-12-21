import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { AccountPanel } from './account-panel';

type Account = { id: string; name: string; status: string };

function serverBase(): string {
  return process.env.SERVER_INTERNAL_URL ?? 'http://localhost:3001';
}

/**
 * The account check runs on the server, so an unauthenticated visitor is redirected before any
 * of the page renders. The browser-side panel below keeps the session alive afterwards.
 */
async function currentAccount(): Promise<Account | null> {
  const cookie = (await cookies()).toString();
  const response = await fetch(`${serverBase()}/api/auth/me`, {
    headers: { cookie },
    cache: 'no-store',
  });
  if (response.status === 401) {
    return null;
  }
  if (!response.ok) {
    throw new Error(`the account check failed with ${response.status}`);
  }
  return (await response.json()) as Account;
}

export default async function DashboardPage() {
  const account = await currentAccount();
  if (!account) {
    redirect('/signin');
  }

  return (
    <main>
      <h1>Your devices</h1>
      <AccountPanel name={account.name} status={account.status} />

      <h2>Get started</h2>
      <ol className="muted">
        <li>Install the Windows agent on the machine you want to control.</li>
        <li>Pair it from this account. The confirmation happens on that machine, not here.</li>
        <li>Connect your AI client once a device is paired.</li>
      </ol>

      <p>
        <a href="/dashboard/connect">Connect an AI client</a>
      </p>
    </main>
  );
}
