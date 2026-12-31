import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, inArray, sql } from 'drizzle-orm';
import { buildApp } from '../src/app.js';
import { createDb } from '../src/db/client.js';
import { accounts, inviteRedemptions, invitedEmails, waitlistEntries } from '../src/db/schema.js';
import { hashEmail } from '../src/lib/accounts.js';
import { waitlistStanding } from '../src/lib/admission.js';
import { loadConfig } from '../src/lib/config.js';

const STAMP = Date.now();
const address = (name: string) => `invite-signup-${STAMP}-${name}@example.test`;
/** Every address this suite signed in, so the cleanup removes exactly its own rows. */
const created: string[] = [];

const config = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: process.env.DATABASE_URL,
  SESSION_SECRET: 'invite-signup-secret-00000000000',
  EMAIL_ENCRYPTION_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
  GOOGLE_CLIENT_ID: 'test-client-id',
  GOOGLE_CLIENT_SECRET: 'test-client-secret',
  PUBLIC_BASE_URL: 'http://localhost:3000',
  MCP_BASE_URL: 'http://localhost:3001',
  LOG_LEVEL: 'error',
  OPERATOR_EMAILS: 'invite-signup-operator@example.test',
});

const database = createDb(config.DATABASE_URL);
const app = await buildApp(config, { checkDatabase: () => database.ping(), database: database.db });

function cookieHeader(setCookie: string | string[] | undefined, name: string): string {
  const list = setCookie === undefined ? [] : Array.isArray(setCookie) ? setCookie : [setCookie];
  for (const raw of list) {
    const pair = raw.split(';')[0] ?? '';
    if (pair.startsWith(name + '=')) {
      return pair;
    }
  }
  return '';
}

/** A signed-in person, the way the suite reaches better-auth without Google: email and password. */
async function signIn(email: string): Promise<string> {
  created.push(email);
  const password = 'invite-signup-password-123456';
  await app.inject({
    method: 'POST',
    url: '/api/auth/sign-up/email',
    payload: { email, password, name: 'Invite Person' },
  });
  const answer = await app.inject({
    method: 'POST',
    url: '/api/auth/sign-in/email',
    payload: { email, password },
  });
  expect(answer.statusCode, answer.body).toBe(200);
  return cookieHeader(answer.headers['set-cookie'], 'better-auth.session_token');
}

/** Let somebody in through the allowlist, which is the admin override (D13). */
async function allowlisted(email: string): Promise<string> {
  await database.db
    .insert(invitedEmails)
    .values({ emailHash: hashEmail(email) })
    .onConflictDoNothing();
  return signIn(email);
}

async function landing(cookie: string, code?: string): Promise<{ status: number; body: Record<string, unknown>; setCookie?: string | string[] }> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/signup/landing',
    headers: {
      cookie: code ? `${cookie}; regency_invite=${code}` : cookie,
    },
  });
  return { status: response.statusCode, body: response.json(), setCookie: response.headers['set-cookie'] };
}

beforeEach(async () => {
  // An empty line before every case, not just at the top of the file.
  //
  // Two reasons, both learned the hard way. A leftover row from a crashed or repeated run made the
  // totals read 3 of 4 where the truth was 1 of 1. And rows written by earlier cases in this same
  // file (the quota test's second person, the self-code test's stranger) pushed the later position
  // assertions down the line, so a test could only pass if it happened to run first.
  //
  // Both tables belong to this feature alone: nothing else in the repository writes to them, so
  // clearing them here cannot touch another suite's data. afterAll still removes only the rows this
  // run created, by hash, so the database is left as it was found.
  await database.db.delete(inviteRedemptions);
  await database.db.delete(waitlistEntries);
});

afterAll(async () => {
  const hashes = [...new Set(created.map(hashEmail))];
  if (hashes.length > 0) {
    await database.db.delete(waitlistEntries).where(inArray(waitlistEntries.emailHash, hashes));
    await database.db.delete(invitedEmails).where(inArray(invitedEmails.emailHash, hashes));
    await database.db.delete(accounts).where(inArray(accounts.emailHash, hashes));
  }
  await database.db.delete(inviteRedemptions);
  await app.close();
  await database.close();
});

describe('R05 admission across sign-in and dashboard requests', () => {
  const get = (cookie: string, url: string) => app.inject({ method: 'GET', url, headers: { cookie } });

  it.each(['link', 'no link'])('returns only the waitlist standing after sign-in (%s)', async source => {
    const email = address('private-' + (source === 'link' ? 'link' : 'direct'));
    const cookie = await signIn(email);
    const result = await landing(cookie, source === 'link' ? 'abc12def34' : undefined);
    expect(result.status).toBe(200);
    expect(result.body.state).toBe('waitlisted');
    expect(JSON.stringify(result).includes(email)).toBe(false);
    expect(result.body).toEqual({ state: 'waitlisted', position: 1, total: 1 });
    expect((await get(cookie, '/api/signup/waitlist')).json()).toEqual({ admitted: false, position: 1, total: 1 });
    expect((await get(cookie, '/api/me')).statusCode).toBe(401);
  });

  it.each(['/api/me', '/api/devices', '/api/signup/waitlist'])('keeps a new session waiting when %s arrives first', async url => {
    const email = address(url.split('/').pop()!);
    const cookie = await signIn(email);
    const first = await get(cookie, url);
    if (url === '/api/signup/waitlist') {
      expect(first.json()).toMatchObject({ admitted: false });
    } else {
      expect(first.statusCode).toBe(401);
    }
    const [row] = await database.db.select().from(accounts).where(eq(accounts.emailHash, hashEmail(email)));
    expect(row).toMatchObject({ admission: 'waiting', inviteCode: null });
    expect((await landing(cookie)).body.state).toBe('waitlisted');
    expect((await get(cookie, '/api/me')).statusCode).toBe(401);
  });

  it('only spends a personal invite at landing and keeps admission on the next sign-in', async () => {
    const owner = await allowlisted(address('r05-owner'));
    const code = (await get(owner, '/api/me')).json().invite.code;
    const email = address('r05-member');
    const cookie = await signIn(email);
    expect((await get(cookie + '; regency_invite=' + code, '/api/me')).statusCode).toBe(401);
    expect(await database.db.select().from(inviteRedemptions)).toHaveLength(0);
    expect((await landing(cookie, code)).body).toEqual({ state: 'admitted', reason: 'invite' });
    const me = await get(cookie, '/api/me');
    expect(me.statusCode).toBe(200);
    const next = await signIn(email);
    expect((await landing(next)).body).toEqual({ state: 'admitted', reason: 'already' });
    expect((await get(next, '/api/me')).json().id).toBe(me.json().id);
    expect(await database.db.select().from(inviteRedemptions)).toHaveLength(1);
  });

  it('honors an admin invitation added after joining the line without spending a code', async () => {
    const email = address('r05-override');
    const cookie = await signIn(email);
    expect((await landing(cookie)).body.state).toBe('waitlisted');
    await database.db.insert(invitedEmails).values({ emailHash: hashEmail(email) });
    expect((await get(cookie, '/api/me')).statusCode).toBe(200);
    expect((await get(cookie, '/api/signup/waitlist')).json().admitted).toBe(true);
    const [entry] = await database.db.select().from(waitlistEntries).where(eq(waitlistEntries.emailHash, hashEmail(email)));
    expect(entry!.status).toBe('admitted');
    expect(await database.db.select().from(inviteRedemptions)).toHaveLength(0);
  });

  it.each(['suspended', 'deleted', 'different-owner'])('refuses a %s account before spending an invite', async kind => {
    const owner = await allowlisted(address('owner-' + kind));
    const code = (await get(owner, '/api/me')).json().invite.code;
    const email = address('blocked-' + kind);
    const cookie = await signIn(email);
    expect((await landing(cookie)).body.state).toBe('waitlisted');
    const patch = kind === 'deleted' ? { deletedAt: new Date() }
      : kind === 'suspended' ? { status: 'suspended' } : { authUserId: 'other-' + STAMP };
    await database.db.update(accounts).set(patch).where(eq(accounts.emailHash, hashEmail(email)));
    expect((await landing(cookie, code)).status).toBe(401);
    expect((await get(cookie, '/api/me')).statusCode).toBe(401);
    expect((await get(cookie, '/api/signup/waitlist')).statusCode).toBe(401);
    const [account] = await database.db.select().from(accounts).where(eq(accounts.emailHash, hashEmail(email)));
    expect(account).toMatchObject({ ...patch, admission: 'waiting' });
    expect(await database.db.select().from(inviteRedemptions)).toHaveLength(0);
  });

  it('never admits through a waiting account’s code', async () => {
    const email = address('r05-waiting-owner');
    await landing(await signIn(email));
    await database.db.update(accounts).set({ inviteCode: 'abcdef4862' }).where(eq(accounts.emailHash, hashEmail(email)));
    const result = await landing(await signIn(address('r05-invitee')), 'abcdef4862');
    expect(result.body.state).toBe('waitlisted');
    expect(await database.db.select().from(inviteRedemptions)).toHaveLength(0);
  });
});

describe('invite links and the waitlist', () => {
  it('gives every admitted account a personal code and counts what it spends', async () => {
    const inviter = address('owner');
    const cookie = await allowlisted(inviter);

    const me = await app.inject({ method: 'GET', url: '/api/me', headers: { cookie } });
    expect(me.statusCode, me.body).toBe(200);
    const body = me.json() as { invite: { code: string; used: number; limit: number }; image: string | null };
    expect(body.invite.code).toMatch(/^[a-z0-9]{10}$/);
    expect(body.invite.used).toBe(0);
    expect(body.invite.limit).toBe(5);
    // No provider picture in a password sign-in, and the header falls back to initials for that.
    expect(body.image).toBeNull();

    // The same code comes back on the next read rather than a new one being minted.
    const again = await app.inject({ method: 'GET', url: '/api/me', headers: { cookie } });
    expect((again.json() as { invite: { code: string } }).invite.code).toBe(body.invite.code);
  });

  it('admits through an invite, spends it once, and records who invited whom', async () => {
    const inviter = address('inviter');
    const inviterCookie = await allowlisted(inviter);
    const me = (await app.inject({ method: 'GET', url: '/api/me', headers: { cookie: inviterCookie } })).json() as {
      invite: { code: string };
    };
    // `invite.code`, not `code`: the payload carries the code inside `invite`, and destructuring a
    // top-level `code` produced `undefined` here, so no invite cookie was ever sent and the landing
    // fell through to the waitlist. Read the field, then prove it is a code before using it.
    const code = me.invite.code;
    expect(code).toMatch(/^[a-z0-9]{10}$/);

    const invitee = address('invitee');
    const inviteeCookie = await signIn(invitee);

    const first = await landing(inviteeCookie, code);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body).toEqual({ state: 'admitted', reason: 'invite' });
    // The code does not stay in the browser once it has been used.
    expect(String(first.setCookie)).toContain('regency_invite=;');

    const [inviteeRow] = await database.db
      .select({ id: accounts.id, admission: accounts.admission, invitedBy: accounts.invitedByAccountId })
      .from(accounts)
      .where(eq(accounts.emailHash, hashEmail(invitee)));
    expect(inviteeRow!.admission).toBe('admitted');
    expect(inviteeRow!.invitedBy).toBeTruthy();

    // Landing again is not a second spend.
    const second = await landing(inviteeCookie, code);
    expect(second.body).toEqual({ state: 'admitted', reason: 'already' });
    const spent = await database.db
      .select({ id: inviteRedemptions.id })
      .from(inviteRedemptions)
      .where(eq(inviteRedemptions.inviteeAccountId, inviteeRow!.id));
    expect(spent).toHaveLength(1);

    const counted = (await app.inject({ method: 'GET', url: '/api/me', headers: { cookie: inviterCookie } })).json() as {
      invite: { used: number };
    };
    expect(counted.invite.used).toBe(1);
  });

  it('stops at the quota and puts the next person in the line', async () => {
    const inviter = address('quota');
    const inviterCookie = await allowlisted(inviter);
    const { invite } = (await app.inject({ method: 'GET', url: '/api/me', headers: { cookie: inviterCookie } })).json() as {
      invite: { code: string };
    };
    // One place instead of five, so the test spends the cap rather than describing it.
    await database.db
      .update(accounts)
      .set({ inviteQuota: 1 })
      .where(eq(accounts.emailHash, hashEmail(inviter)));

    const first = await landing(await signIn(address('quota-first')), invite.code);
    expect(first.body).toEqual({ state: 'admitted', reason: 'invite' });

    const second = await landing(await signIn(address('quota-second')), invite.code);
    expect(second.body.state).toBe('waitlisted');
    expect(second.body.position).toBeGreaterThan(0);
  });

  it('does not admit the inviter through their own code', async () => {
    const person = address('self');
    const cookie = await signIn(person);
    // Not allowlisted, so the account exists only as a waiting row after this call.
    const first = await landing(cookie);
    expect(first.body.state).toBe('waitlisted');

    const code = 'aaaaaaaabc';
    await database.db
      .update(accounts)
      .set({ inviteCode: code })
      .where(eq(accounts.emailHash, hashEmail(person)));
    const own = await landing(cookie, code);
    expect(own.body.state).toBe('waitlisted');
  });

  it('puts a signed-in stranger in the line, keeps their place, and refuses them everything else', async () => {
    const first = address('stranger-one');
    const second = address('stranger-two');

    const firstCookie = await signIn(first);
    const landed = await landing(firstCookie);
    // The line is shared with every other suite in the run, so a stranger's place is asserted
    // relative to the line rather than as "position 1": joining puts you at the back of whatever
    // is already there. Asserting an absolute position made this fail whenever anything else had
    // joined first, which is what turned CI red.
    expect(landed.body.state).toBe('waitlisted');
    expect(landed.body.position).toBe(landed.body.total);
    expect(landed.body.total).toBeGreaterThanOrEqual(1);

    const secondCookie = await signIn(second);
    const secondLanding = await landing(secondCookie);
    expect(secondLanding.body.state).toBe('waitlisted');
    expect(secondLanding.body.total).toBe(landed.body.total + 1);
    expect(secondLanding.body.position).toBe(landed.body.position + 1);

    // The waitlist page can read its own place, because it uses the ungated session.
    const standing = await app.inject({ method: 'GET', url: '/api/signup/waitlist', headers: { cookie: firstCookie } });
    expect(standing.statusCode, standing.body).toBe(200);
    expect(standing.json()).toMatchObject({ admitted: false, position: landed.body.position });

    // Nothing else answers: the same session is not an account yet.
    for (const url of ['/api/me', '/api/devices', '/api/passkeys']) {
      const refused = await app.inject({ method: 'GET', url, headers: { cookie: firstCookie } });
      expect(refused.statusCode, url).toBe(401);
    }

    // A second landing does not move them to the back of the line.
    const again = await landing(firstCookie);
    expect(again.body).toMatchObject({ position: landed.body.position });
  });

  it('R09 takes an address before sign-in and keeps its place private across repeats', async () => {
    const email = address('form');
    const first = await app.inject({ method: 'POST', url: '/api/waitlist', payload: { email } });
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json()).toEqual({ ok: true });
    const place = await waitlistStanding(database.db, hashEmail(email));
    expect(place).toMatchObject({ position: 1, total: 1, status: 'waiting' });

    const again = await app.inject({ method: 'POST', url: '/api/waitlist', payload: { email: ' ' + email.toUpperCase() + ' ' } });
    expect(again.statusCode).toBe(200);
    expect(again.body).toBe(first.body);
    expect(await waitlistStanding(database.db, hashEmail(email))).toEqual(place);

    // Signing in later keeps the place the form already had.
    const cookie = await signIn(email);
    const landed = await landing(cookie);
    expect(landed.body).toMatchObject({ state: 'waitlisted', position: place!.position });
    const own = await app.inject({ method: 'GET', url: '/api/signup/waitlist', headers: { cookie } });
    expect(own.json()).toMatchObject({ admitted: false, position: 1, total: 1 });
  });

  it('R09 rejects invalid input without writing a row or echoing the address', async () => {
    const bad = await app.inject({ method: 'POST', url: '/api/waitlist', payload: { email: 'not-an-address' } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().code).toBe('E_BAD_ARGS');
    expect(bad.body).not.toContain('not-an-address');
    expect(await database.db.select().from(waitlistEntries)).toHaveLength(0);
  });

  it('R23 pages the operator queue with stable positions and an empty state', async () => {
    const cookie = await allowlisted('invite-signup-operator@example.test');
    const page = (offset: number) => app.inject({
      method: 'GET', url: '/api/operator/waitlist?limit=1&offset=' + offset, headers: { cookie },
    });
    expect((await page(0)).json()).toEqual({ waiting: 0, entries: [], nextOffset: null });
    for (const label of ['first', 'second']) {
      const response = await app.inject({ method: 'POST', url: '/api/waitlist', payload: { email: address(label) } });
      expect(response.statusCode).toBeLessThan(300);
    }
    const first = (await page(0)).json();
    expect(first).toMatchObject({ waiting: 2, entries: [{ position: 1 }], nextOffset: 1 });
    const last = (await page(first.nextOffset)).json();
    expect(last).toMatchObject({ waiting: 2, entries: [{ position: 2 }], nextOffset: null });
    expect(first.entries[0].id).not.toBe(last.entries[0].id);
    expect((await page(-1)).statusCode).toBe(400);
    const ordinary = await allowlisted(address('ordinary'));
    const refused = await app.inject({ method: 'GET', url: '/api/operator/waitlist?limit=1', headers: { cookie: ordinary } });
    expect(refused.statusCode).toBe(404);
    expect(refused.body).not.toContain(address('first'));
  });
  it('R24 restricts issue and revocation, rejects expired codes, and spends each operator code once', async () => {
    const admin = await allowlisted('invite-signup-operator@example.test');
    const ordinary = await allowlisted(address('ordinary'));
    const issue = (cookie: string) => app.inject({
      method: 'POST', url: '/api/operator/invitations', headers: { cookie }, payload: {},
    });
    const revoke = (cookie: string, id: string) => app.inject({
      method: 'POST', url: '/api/operator/invitations/' + id + '/revoke', headers: { cookie }, payload: {},
    });
    expect((await issue(ordinary)).statusCode).toBe(404);
    const issued = await issue(admin);
    expect(issued.statusCode).toBe(201);
    const { id, code } = issued.json();
    const active = await app.inject({ method: 'GET', url: '/api/operator/invitations', headers: { cookie: admin } });
    expect(active.json()).toContainEqual({ id, expiresAt: expect.any(String) });
    expect(active.body).not.toContain(code);
    expect((await app.inject({ method: 'GET', url: '/api/operator/invitations', headers: { cookie: ordinary } })).statusCode).toBe(404);
    expect(code).toMatch(/^[a-z0-9]{32}$/);
    expect((await revoke(ordinary, id)).statusCode).toBe(404);
    const a = await signIn(address('candidate-a'));
    const b = await signIn(address('candidate-b'));
    const results = await Promise.all([landing(a, code), landing(b, code)]);
    expect(results.map(r => r.body.state).sort()).toEqual(['admitted', 'waitlisted']);
    expect((await revoke(admin, id)).statusCode).toBe(409);
    const cancelled = (await issue(admin)).json();
    expect((await revoke(admin, cancelled.id)).statusCode).toBe(204);
    const candidate = await signIn(address('candidate-c'));
    expect((await landing(candidate, cancelled.code)).body.state).toBe('waitlisted');
    const expired = (await issue(admin)).json();
    await database.db.execute(sql`update operator_invitations set expires_at = now() - interval '1 second' where id = ${expired.id}`);
    expect((await landing(candidate, expired.code)).body.state).toBe('waitlisted');
    const audit = await database.db.execute(sql`select * from audit_events where subject_id in (${id}, ${cancelled.id}, ${expired.id})`);
    expect(audit.rows.map(row => row.action).sort()).toEqual([
      'invitation.issued', 'invitation.issued', 'invitation.issued', 'invitation.redeemed', 'invitation.revoked',
    ]);
    const saved = await database.db.execute(sql`select * from operator_invitations`);
    for (const secret of [code, cancelled.code, expired.code]) {
      expect(JSON.stringify([saved.rows, audit.rows])).not.toContain(secret);
    }
  });

  it('lets an operator read the line and admit somebody by hand', async () => {
    const person = address('hand');
    const personCookie = await signIn(person);
    await landing(personCookie);

    const operatorCookie = await allowlisted('invite-signup-operator@example.test');

    const list = await app.inject({ method: 'GET', url: '/api/operator/waitlist', headers: { cookie: operatorCookie } });
    expect(list.statusCode, list.body).toBe(200);
    const entries = (list.json() as { entries: { id: string; email: string | null; status: string }[] }).entries;
    const entry = entries.find(row => row.email === person);
    expect(entry, 'the waitlisted address is not in the line').toBeTruthy();
    expect(entry!.status).toBe('waiting');

    const admitted = await app.inject({
      method: 'POST',
      url: `/api/operator/waitlist/${entry!.id}/admit`,
      headers: { cookie: operatorCookie },
    });
    expect(admitted.statusCode, admitted.body).toBe(200);
    expect(admitted.json()).toMatchObject({ admitted: true });

    // R09: submitting someone else's address cannot reveal or reverse admission.
    const repeat = await app.inject({ method: 'POST', url: '/api/waitlist', payload: { email: person } });
    expect(repeat.statusCode).toBe(200);
    expect(repeat.json()).toEqual({ ok: true });
    expect(await waitlistStanding(database.db, hashEmail(person))).toMatchObject({ status: 'admitted', total: 0 });

    // The account can use the product now, and the address is on the allowlist so a fresh
    // sign-in stays admitted.
    const me = await app.inject({ method: 'GET', url: '/api/me', headers: { cookie: personCookie } });
    expect(me.statusCode, me.body).toBe(200);
    const allowlistedNow = await database.db
      .select({ emailHash: invitedEmails.emailHash })
      .from(invitedEmails)
      .where(eq(invitedEmails.emailHash, hashEmail(person)));
    expect(allowlistedNow).toHaveLength(1);

    // A stranger who is not an operator cannot see the line at all.
    const refused = await app.inject({ method: 'GET', url: '/api/operator/waitlist', headers: { cookie: personCookie } });
    expect(refused.statusCode).toBe(404);
  });
});

describe('R06 atomic invite redemption', () => {
  async function lastPlace(label: string) {
    const cookie = await allowlisted(address('owner-' + label));
    const me = await app.inject({ method: 'GET', url: '/api/me', headers: { cookie } });
    expect(me.statusCode).toBe(200);
    const { id, invite } = me.json();
    await database.db.update(accounts).set({ inviteQuota: 1 }).where(eq(accounts.id, id));
    return invite.code as string;
  }

  const spends = (code: string) => database.db.select().from(inviteRedemptions).where(eq(inviteRedemptions.code, code));

  async function race(code: string, first: string, second: string) {
    // Hold the inviter until both HTTP requests overlap in PostgreSQL, regardless of runner speed.
    const { pending } = await database.db.transaction(async tx => {
      await tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.inviteCode, code)).for('update');
      const pending = Promise.all([landing(first, code), landing(second, code)]);
      await vi.waitFor(async () => {
        const blocked = await database.db.execute(sql`
          SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'
        `);
        expect(blocked.rows[0]!.n).toBeGreaterThanOrEqual(2);
      }, { timeout: 3000 });
      return { pending };
    });
    return pending;
  }

  it('gives the last place to one of two concurrent applicants', async () => {
    const code = await lastPlace('quota');
    const a = await signIn(address('race-a'));
    const b = await signIn(address('race-b'));
    const results = await race(code, a, b);
    expect(results.map(r => r.body.state).sort()).toEqual(['admitted', 'waitlisted']);
    const spent = await spends(code);
    expect(spent).toHaveLength(1);
    for (const [i, cookie] of [a, b].entries()) {
      const me = await app.inject({ method: 'GET', url: '/api/me', headers: { cookie } });
      if (results[i]!.body.state === 'admitted') expect(me.json().id).toBe(spent[0]!.inviteeAccountId);
      else expect(me.statusCode).toBe(401);
    }
  });

  it('serializes two first landings for one person and spends only once', async () => {
    const code = await lastPlace('same');
    const email = address('repeat');
    const results = await race(code, await signIn(email), await signIn(email));
    expect(results.map(r => r.body.reason).sort()).toEqual(['already', 'invite']);
    expect(await spends(code)).toHaveLength(1);
    expect(await database.db.select().from(waitlistEntries)).toHaveLength(0);
  });

  it.each(['accounts', 'waitlist_entries'])('rolls back a failed %s write and permits one retry', async table => {
    const code = await lastPlace(table);
    const email = address('fault-' + table);
    const cookie = await signIn(email);
    expect((await landing(cookie)).body.state).toBe('waitlisted');
    const hash = hashEmail(email);
    const column = table === 'accounts' ? 'admission' : 'status';
    // Scope this temporary fault to one synthetic address on the isolated test database.
    const target = sql.identifier(table);
    const fault = sql.identifier('r06_' + hash.slice(0, 16));
    await database.db.execute(sql`ALTER TABLE ${target} ADD CONSTRAINT ${fault}
      CHECK (email_hash <> ${sql.raw("'" + hash + "'")} OR ${sql.identifier(column)} <> 'admitted') NOT VALID`);
    try {
      const failed = await landing(cookie, code);
      expect(failed.status).toBe(500);
      expect(failed.body.code).toBe('E_INTERNAL');
    } finally {
      await database.db.execute(sql`ALTER TABLE ${target} DROP CONSTRAINT ${fault}`);
    }
    expect(await spends(code)).toHaveLength(0);
    const [member] = await database.db.select().from(accounts).where(eq(accounts.emailHash, hash));
    expect(member).toMatchObject({ admission: 'waiting', admittedAt: null, invitedByAccountId: null });
    const [entry] = await database.db.select().from(waitlistEntries).where(eq(waitlistEntries.emailHash, hash));
    expect(entry).toMatchObject({ status: 'waiting', admittedAt: null });
    expect((await landing(cookie, code)).body).toEqual({ state: 'admitted', reason: 'invite' });
    expect(await spends(code)).toHaveLength(1);
    const [closed] = await database.db.select().from(waitlistEntries).where(eq(waitlistEntries.emailHash, hash));
    expect(closed).toMatchObject({ status: 'admitted', accountId: member!.id });
  });

  it('does not spend a place when the browser omits the expired cookie', async () => {
    const code = await lastPlace('expiry');
    const cookie = await signIn(address('expired'));
    expect((await landing(cookie)).body.state).toBe('waitlisted');
    expect(await spends(code)).toHaveLength(0);
    const fresh = await landing(cookie, code);
    expect(fresh.body.reason).toBe('invite');
    expect(String(fresh.setCookie)).toContain('Max-Age=0');
    expect(await spends(code)).toHaveLength(1);
  });
});

