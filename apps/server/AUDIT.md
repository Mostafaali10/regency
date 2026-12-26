# Audit history and sessions

Both session paths expire after 24 hours without authenticated use. Active
sessions renew on use with no fixed lifetime. Better Auth uses a rolling
24-hour expiry. The legacy session path also rolls its cookie and row forward
30 days and separately checks the 24-hour idle cutoff. The earlier limit wins.

GET /api/audit returns recent account events and tool metadata for the
signed-in account. POST /api/audit/export requires fresh passkey confirmation
for each page. Start with an empty body. While complete is false, send the
returned nextCursor object as the cursor field of the next POST. Append each
page's calls and events separately. Each list is limited to 5,000 rows per
page, ordered newest first with row ID as the tie breaker. Counts describe
the account at query time. An export is not a database snapshot.

The hourly receipt maintenance task marks up to 500 calls still running after
ten minutes as unknown, oldest first. It never dispatches work.
