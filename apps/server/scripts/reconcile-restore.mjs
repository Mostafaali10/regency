import { pathToFileURL } from 'node:url';
import pg from 'pg';

/**
 * Make a restored database match the revocations that happened after the snapshot.
 *
 * A dump is a photograph. Restoring it puts back every session, every OAuth grant, every passkey
 * and every device that existed at that moment, including the ones revoked since. This runs after
 * `pg_restore` and before the server is allowed to serve again:
 *
 *   1. every live session and OAuth token goes, because none of them were issued by this database;
 *   2. every passkey, device and device grant named in the ledger is removed again.
 *
 * The ledger table is excluded from the dump, so it is the one record a restore cannot roll back.
 */
export async function reconcileAfterRestore(connectionString = process.env.DATABASE_URL) {
  if (!connectionString) {
    throw new Error('DATABASE_URL must be set');
  }
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    await client.query('BEGIN');
    const legacy = await client.query('UPDATE sessions SET revoked_at = now() WHERE revoked_at IS NULL');
    const sessions = await client.query('DELETE FROM auth_session');
    const access = await client.query('DELETE FROM auth_oauth_access_token');
    const refresh = await client.query('DELETE FROM auth_oauth_refresh_token');
    const passkeys = await client.query(
      "DELETE FROM passkeys WHERE id IN (SELECT subject_id::uuid FROM revocations WHERE subject_type = 'passkey')",
    );
    const devices = await client.query(
      "UPDATE devices SET status = 'revoked', revoked_at = COALESCE(revoked_at, now()) " +
        "WHERE id IN (SELECT subject_id::uuid FROM revocations WHERE subject_type = 'device')",
    );
    const grants = await client.query(
      "DELETE FROM device_accounts WHERE device_id IN " +
        "(SELECT subject_id::uuid FROM revocations WHERE subject_type IN ('device', 'device_grant'))",
    );
    await client.query('COMMIT');
    return {
      legacySessions: legacy.rowCount ?? 0,
      sessions: sessions.rowCount ?? 0,
      tokens: (access.rowCount ?? 0) + (refresh.rowCount ?? 0),
      passkeys: passkeys.rowCount ?? 0,
      devices: devices.rowCount ?? 0,
      grants: grants.rowCount ?? 0,
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    await client.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  reconcileAfterRestore()
    .then(result => {
      console.log('reconciled after restore:', JSON.stringify(result));
    })
    .catch(error => {
      console.error('reconcile failed:', error.message);
      process.exit(1);
    });
}
