import { buildApp } from './app.js';
import { loadConfig } from './lib/config.js';
import { attachAgentChannel } from './ws/channel.js';

const config = loadConfig();
const app = await buildApp(config);

// The agent dials out to /agent-ws and holds the connection open. No inbound port
// is ever opened on a user machine.
const channel = attachAgentChannel(app.server, { log: app.log });

await app.listen({ port: config.PORT, host: config.HOST });

let shuttingDown = false;

async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  app.log.info({ signal }, 'shutting down');

  // Stop accepting connections, drop agent sockets, then exit. A dropped channel
  // fails closed on the device side: results are never replayed.
  channel.close();
  await app.close();
  process.exit(0);
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    void shutdown(signal);
  });
}
