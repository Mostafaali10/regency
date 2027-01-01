-- D30: the grant is YourHand's two scopes, `devices.read` and `devices.control`.
--
-- Two different arrays hold a scope name, and they spell it differently. A device grant
-- (`device_accounts.scope`) holds `fs.read`, `fs.write`, `fs.execute` and `fs.admin`; a consent
-- row and a token hold the names the token carries, `read`, `write` and `execute`, beside the
-- identity scopes. Both are rewritten here, or a machine would keep a grant no scope matches and
-- every existing connection would be refused at its next call.
--
-- `fs.read` and `read` become `devices.read`; `fs.write`, `fs.execute`, `write` and `execute`
-- become `devices.control`, because a write-only grant no longer exists as a distinct thing (D30
-- says so). `fs.admin` is not a scope and is carried through unchanged: the privileged path still
-- requires it on the machine.
--
-- Order is preserved, the first occurrence wins, and a value this migration does not know is left
-- exactly as it was, so identity scopes (`openid`, `profile`, `email`, `offline_access`) and a
-- grant of `read` written by an older rehearsal both survive untouched.
--
-- Nothing is dropped and no row is rewritten beyond these arrays: `auth_oauth_client.scopes` is
-- the client's registration, not a grant, and a client that still asks for the old names has to
-- register again. That is the price of renaming a scope, and it is stated in the release notes.
UPDATE "device_accounts" SET "scope" = COALESCE((
  SELECT array_agg(mapped ORDER BY first_at)
  FROM (
    SELECT mapped, min(ord) AS first_at
    FROM (
      SELECT CASE
               WHEN s = 'fs.read' THEN 'devices.read'
               WHEN s = 'fs.write' OR s = 'fs.execute' THEN 'devices.control'
               ELSE s
             END AS mapped,
             ord
      FROM unnest("device_accounts"."scope") WITH ORDINALITY AS u(s, ord)
    ) mapped_values
    GROUP BY mapped
  ) unique_values
), "device_accounts"."scope");--> statement-breakpoint

UPDATE "auth_oauth_consent" SET "scopes" = COALESCE((
  SELECT array_agg(mapped ORDER BY first_at)
  FROM (
    SELECT mapped, min(ord) AS first_at
    FROM (
      SELECT CASE
               WHEN s = 'read' OR s = 'fs.read' THEN 'devices.read'
               WHEN s = 'write' OR s = 'execute' OR s = 'fs.write' OR s = 'fs.execute' THEN 'devices.control'
               ELSE s
             END AS mapped,
             ord
      FROM unnest("auth_oauth_consent"."scopes") WITH ORDINALITY AS u(s, ord)
    ) mapped_values
    GROUP BY mapped
  ) unique_values
), "auth_oauth_consent"."scopes");--> statement-breakpoint

UPDATE "auth_oauth_access_token" SET "scopes" = COALESCE((
  SELECT array_agg(mapped ORDER BY first_at)
  FROM (
    SELECT mapped, min(ord) AS first_at
    FROM (
      SELECT CASE
               WHEN s = 'read' OR s = 'fs.read' THEN 'devices.read'
               WHEN s = 'write' OR s = 'execute' OR s = 'fs.write' OR s = 'fs.execute' THEN 'devices.control'
               ELSE s
             END AS mapped,
             ord
      FROM unnest("auth_oauth_access_token"."scopes") WITH ORDINALITY AS u(s, ord)
    ) mapped_values
    GROUP BY mapped
  ) unique_values
), "auth_oauth_access_token"."scopes");--> statement-breakpoint

UPDATE "auth_oauth_refresh_token" SET "scopes" = COALESCE((
  SELECT array_agg(mapped ORDER BY first_at)
  FROM (
    SELECT mapped, min(ord) AS first_at
    FROM (
      SELECT CASE
               WHEN s = 'read' OR s = 'fs.read' THEN 'devices.read'
               WHEN s = 'write' OR s = 'execute' OR s = 'fs.write' OR s = 'fs.execute' THEN 'devices.control'
               ELSE s
             END AS mapped,
             ord
      FROM unnest("auth_oauth_refresh_token"."scopes") WITH ORDINALITY AS u(s, ord)
    ) mapped_values
    GROUP BY mapped
  ) unique_values
), "auth_oauth_refresh_token"."scopes");
