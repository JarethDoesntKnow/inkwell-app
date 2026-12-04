import { once } from 'node:events';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

if (!process.send) throw new Error('Start this server through Inkwell Desktop.');

try {
  const entry = pathToFileURL(resolve(process.argv[2], 'apps/server/dist/index.js'));
  const { start, createLocalProfileSession } = await import(entry);
  const cookie = createLocalProfileSession();
  const server = start();
  process.once('disconnect', () => process.emit('SIGTERM', 'SIGTERM'));
  if (!server.listening) await once(server, 'listening');
  process.send({ port: server.address().port, cookie });
} catch (error) {
  process.send({ error: error.message, code: error.code }, () => process.exit(1));
}
