import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { createApp } from './app.ts';
import { Store } from './store.ts';
import { FakeWhatsApp, WhatsAppWeb } from './whatsapp.ts';

const root = path.resolve(import.meta.dirname, '..');
const dataDir = path.resolve(root, process.env.DATA_DIR ?? 'data');
const port = Number(process.env.PORT ?? 4600);
const fake = process.env.WA_FAKE === '1';
mkdirSync(path.join(dataDir, 'attachments'), { recursive: true });

const store = new Store(path.join(dataDir, 'portal.db'));
const wa = fake ? new FakeWhatsApp(800) : new WhatsAppWeb(path.join(dataDir, 'whatsapp'));
const app = createApp({ store, wa, dataDir, distDir: path.join(root, 'dist'), sender: fake ? { gap: () => 1_200 } : {} });

// A second copy must fail here, before it touches the database or the browser profile.
const server = app.listen(port, '127.0.0.1', (err?: Error) => {
  if (err) {
    console.error((err as NodeJS.ErrnoException).code === 'EADDRINUSE'
      ? `Port ${port} is in use. Bulk Message may already be open at http://localhost:${port}` : err.message);
    process.exit(1);
  }
  store.recover();
  const url = `http://localhost:${port}`;
  console.log(`\n  Bulk Message is running at ${url}${fake ? ' (demo: nothing is really sent)' : ''}\n  Keep this window open. Press Ctrl+C to quit.\n`);
  if (process.platform === 'darwin' && !process.env.NO_OPEN) spawn('open', [url], { stdio: 'ignore' });
  void wa.start();
});

let quitting = false;
async function quit() {
  if (quitting) return;
  quitting = true;
  console.log('Closing...');
  setTimeout(() => process.exit(1), 10_000).unref();
  await wa.close();
  server.closeAllConnections();
  store.recover();
  store.close();
  process.exit(0);
}
process.on('SIGINT', quit);
process.on('SIGTERM', quit);
process.on('SIGHUP', quit);
// The WhatsApp library can reject in the background; that must not end a send.
process.on('unhandledRejection', (e) => console.error('Background error:', e));
