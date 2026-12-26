import { buildApp } from './app.js';
import { createDb } from './db/client.js';
import { loadConfig } from './lib/config.js';
import { attachAgentChannel } from './ws/channel.js';
import { pruneReceipts, sweepUnfinished } from './mcp/receipts.js';

const config = loadConfig();

// One pool for the process: the readiness probe and every future query share it.
const database = createDb(config.DATABASE_URL);

// The channel is attached below, after app.server exists; the MCP route reads it through this.
let channel: ReturnType<typeof attachAgentChannel> | null = null;

const app = await buildApp(config, {
  checkDatabase: () => database.ping(),
  database: database.db,
  getChannel: () => channel,
});

// The agent dials out to /agent-ws and holds the connection open. No inbound port
// is ever opened on a user machine.
channel = attachAgentChannel(app.server, { log: app.log, database: database.db, config });

await app.listen({ port: config.PORT, host: config.HOST });

// A receipt is only useful until the client stops retrying. Sweeping hourly keeps the table at
// roughly one day of mutating calls without a separate worker to run.
const receiptSweep = setInterval(() => {
  void sweepUnfinished(database.db).catch(() => app.log.warn("Unfinished call sweep failed"));
  void pruneReceipts(database.db).catch((error: unknown) => {
    app.log.warn({ err: (error as Error).message }, 'could not prune mutation receipts');
  });
}, 60 * 60 * 1000);
receiptSweep.unref();

let shuttingDown = false;

async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  app.log.info({ signal }, 'shutting down');

  // Stop accepting connections, drop agent sockets, then close the pool. A dropped channel
  // fails closed on the device side: results are never replayed.
  clearInterval(receiptSweep);
  channel?.close();
  await app.close();
  await database.close();
  process.exit(0);
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    void shutdown(signal);
  });
}
