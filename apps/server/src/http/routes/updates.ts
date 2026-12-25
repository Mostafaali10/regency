import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { FastifyPluginAsync } from 'fastify';
import type { Config } from '../../lib/config.js';

/**
 * The release manifest an installed agent checks against.
 *
 * The signature is what makes this safe to serve from anywhere: the agent verifies it against a
 * public key compiled into it, so a compromised server can withhold an update but cannot invent
 * one. That is why this endpoint returns the manifest as the exact bytes that were signed, plus
 * the signature over them. Parsing and re-serialising it here would change a byte and break the
 * only thing being checked.
 */
export const updateRoutes: FastifyPluginAsync<{ config: Config }> = async (app, options) => {
  app.get('/api/agent/update', async (_request, reply) => {
    const directory = resolve(options.config.UPDATES_DIR);

    let manifest: string;
    let signature: string;
    try {
      manifest = await readFile(join(directory, 'manifest.json'), 'utf8');
      signature = (await readFile(join(directory, 'manifest.json.sig'), 'utf8')).trim();
    } catch {
      // No release published yet is a normal state for a fresh deployment, not an error.
      return reply
        .code(404)
        .send({ code: 'E_NO_RELEASE', message: 'No release has been published.' });
    }

    return { manifest, signature };
  });
};