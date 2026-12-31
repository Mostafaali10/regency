import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { AccountMenu, type InviteProps } from './account-menu';
import { SealMark } from '../mark';

type Account = { id: string; name: string; status: string; image: string | null; invite: InviteProps | null };

function serverBase(): string {
  return process.env.SERVER_INTERNAL_URL ?? 'http://localhost:3001';
}

async function currentAccount(): Promise<Account | null> {
  const cookie = (await cookies()).toString();
  const response = await fetch(`${serverBase()}/api/me`, {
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

/**
 * The session check for every page under /dashboard.
 *
 * It lives here rather than in the page because the sub-pages (connect, a device) were reachable
 * without a session: they are stubs with no data, but a signed-out visitor should never land on
 * them, and one check in the layout covers every route added later.
 */
export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const account = await currentAccount();
  if (!account) {
    redirect('/signin');
  }

  return (
    <>
      <header className="topbar">
        <div className="topbar-left">
          <a href="/dashboard" className="topbar-brand">
            <SealMark id="topbar" size={20} />
            Regency
          </a>
          <span>
            Signed in as <strong>{account.name}</strong>{' '}
            <span className="muted">({account.status})</span>
          </span>
        </div>
        <AccountMenu name={account.name} image={account.image} invite={account.invite} />
      </header>
      {children}
    </>
  );
}
