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
 *   2. every passkey, device, device grant and client consent named in the ledger is removed
 *      again. A client revocation is stored as `clientId:deviceId`, which is the shape the ledger
 *      CSV and restore.sh can carry; without this step the consent rows come back with the dump and
 *      the connections page lists a revoked client as connected.
 *
 * The ledger table is excluded from the dump, so it is the one record a restore cannot roll back.
 */
export async function reconcileAfterRestore(connectionString = process.env.DATABASE_URL) {
  if (!connectionString) {
    throw new Error('DATABASE_URL must be set');
  }
  const client = new pg.Client({ connectionString });
  await client.connect();

  // A dump does not carry every table, and one of them is deliberately missing: the ledger. A
  // restore into a fresh database therefore has no ledger to apply, and an older dump has no
  // session tables. Ask before deleting rather than failing a restore over a table that is
  // simply not there.
  const has = async name =>
    (await client.query('SELECT to_regclass($1) AS oid', ['public.' + name])).rows[0]?.oid != null;
  const none = { rowCount: 0 };

  try {
    await client.query('BEGIN');
    const legacy = (await has('sessions'))
      ? await client.query('UPDATE sessions SET revoked_at = now() WHERE revoked_at IS NULL')
      : none;
    const sessions = (await has('auth_session')) ? await client.query('DELETE FROM auth_session') : none;
    const access = (await has('auth_oauth_access_token'))
      ? await client.query('DELETE FROM auth_oauth_access_token')
      : none;
    const refresh = (await has('auth_oauth_refresh_token'))
      ? await client.query('DELETE FROM auth_oauth_refresh_token')
      : none;

    const ledger = await has('revocations');
    const passkeys = ledger && (await has('passkeys'))
      ? await client.query(
          "DELETE FROM passkeys WHERE id IN (SELECT subject_id::uuid FROM revocations WHERE subject_type = 'passkey')",
        )
      : none;
    const devices = ledger && (await has('devices'))
      ? await client.query(
          "UPDATE devices SET status = 'revoked', revoked_at = COALESCE(revoked_at, now()) " +
            "WHERE id IN (SELECT subject_id::uuid FROM revocations WHERE subject_type = 'device')",
        )
      : none;
    const grants = ledger && (await has('device_accounts'))
      ? await client.query(
          "DELETE FROM device_accounts WHERE device_id IN " +
            "(SELECT subject_id::uuid FROM revocations WHERE subject_type IN ('device', 'device_grant'))",
        )
      : none;
    // The consent row is what the connections page reads, so a revoked client that comes back with
    // the dump shows as connected again and keeps the scopes it was granted. The ledger names the
    // pair as `clientId:deviceId`, which is exactly how the row is keyed here.
    const clients = ledger && (await has('auth_oauth_consent'))
      ? await client.query(
          "DELETE FROM auth_oauth_consent WHERE client_id || ':' || reference_id IN " +
            "(SELECT subject_id FROM revocations WHERE subject_type = 'client')",
        )
      : none;

    await client.query('COMMIT');
    return {
      ledgerApplied: ledger,
      legacySessions: legacy.rowCount ?? 0,
      sessions: sessions.rowCount ?? 0,
      tokens: (access.rowCount ?? 0) + (refresh.rowCount ?? 0),
      passkeys: passkeys.rowCount ?? 0,
      devices: devices.rowCount ?? 0,
      grants: grants.rowCount ?? 0,
      clients: clients.rowCount ?? 0,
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
