import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import type { Plan, Send, Sheet } from '../shared/types.ts';
import { createApp } from '../server/app.ts';
import { Store } from '../server/store.ts';
import { FakeWhatsApp, type Outcome } from '../server/whatsapp.ts';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
let dir: string, store: Store, wa: FakeWhatsApp, server: Server, base: string;

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'portal-'));
  mkdirSync(path.join(dir, 'attachments'));
  store = new Store(path.join(dir, 'db'));
  wa = new FakeWhatsApp();
  wa.goOnline();
  const app = createApp({ store, wa, dataDir: dir, distDir: dir, checkGap: () => 0, sender: { gap: () => 5, offlineGraceMs: 20, keepAwake: false } });
  await new Promise<void>((r) => { server = app.listen(0, '127.0.0.1', () => r()); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  server.closeAllConnections(); server.close();
  await new Promise((r) => setTimeout(r, 40));
  store.close(); rmSync(dir, { recursive: true, force: true });
});

async function api<T = any>(method: string, url: string, body?: unknown, status?: number): Promise<T> {
  const form = body instanceof FormData;
  const res = await fetch(base + url, { method, body: form ? body : body === undefined ? undefined : JSON.stringify(body), headers: form || body === undefined ? {} : { 'Content-Type': 'application/json' } });
  const json = await res.json() as any;
  if (status) assert.equal(res.status, status, JSON.stringify(json)); else assert.ok(res.ok, JSON.stringify(json));
  return json;
}
const file = (data: string | Buffer, name: string, extra: Record<string, string> = {}) => {
  const f = new FormData();
  Object.entries(extra).forEach(([k, v]) => f.append(k, v));
  f.append('file', new Blob([data as any]), name);
  return f;
};
async function until<T>(read: () => Promise<T> | T, ok: (v: T) => boolean): Promise<T> {
  for (let i = 0; i < 400; i++) { const v = await read(); if (ok(v)) return v; await new Promise((r) => setTimeout(r, 5)); }
  throw new Error(`timed out: ${JSON.stringify(await read()).slice(0, 800)}`);
}
async function makeSheet(csv: string) {
  const { id } = await api('POST', '/api/sheets', file(csv, 'f.csv', { name: 'Wedding', nameCol: 'Name', phoneCol: 'Phone' }));
  return until(() => api<Sheet>('GET', `/api/sheets/${id}`), (s) => s.people.every((p) => p.status !== 'unchecked'));
}
const draft = (s: Sheet, text: string, more: object = {}) => api('PUT', `/api/sheets/${s.id}/draft`, { text, fallbacks: {}, attachment: null, ...more });
const plan = (s: Sheet) => api<Plan>('GET', `/api/sheets/${s.id}/plan`);
const send = async (s: Sheet) => (await api('POST', `/api/sheets/${s.id}/send`, { expected: (await plan(s)).recipients.length })).id as number;
const sendAt = (id: number) => api<Send>('GET', `/api/sends/${id}`);
const finished = (id: number) => until(() => sendAt(id), (s) => s.status === 'completed');
const FIVE = 'Name,Phone\nA,9876543211\nB,9876543212\nC,9876543214\nD,9876543215\nE,9876543216\n';
/** Makes the fake hold each message until released. */
function hold() {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const normal = wa.outcome;
  wa.outcome = async (m) => { await gate; return normal(m); };
  return release;
}

test('upload, check, personalise, send', async () => {
  const s = await makeSheet('Name,Phone\nAsha,9876543211\nRavi,9876543210\nMeena,abc\nAsha twin,+919876543211\n,9876543212\nTwo,9876543220 / 9876543219\n');
  assert.deepEqual(s.people.map((p) => p.status), ['on', 'not_on', 'invalid', 'on', 'on', 'on']);
  assert.equal(s.people[5].number, '+919876543219');

  await draft(s, 'Hi {name}');
  const p = await plan(s);
  assert.deepEqual(p.duplicates, [{ number: '+919876543211', kept: 'Asha', dropped: ['Asha twin'] }]);
  assert.match(p.problems[0], /blank/);
  await api('POST', `/api/sheets/${s.id}/send`, { expected: 3 }, 400);

  await draft(s, 'Hi {name}', { fallbacks: { Name: 'Family' } });
  const done = await finished(await send(s));
  assert.deepEqual(wa.sent.map((m) => m.text), ['Hi Asha', 'Hi Family', 'Hi Two']);
  assert.equal(done.counts.sent, 3);
});

test('image with no text', async () => {
  const s = await makeSheet('Name,Phone\nA,9876543211\n');
  const attachment = await api('POST', '/api/attachments', file(PNG, 'invite નિમંત્રણ.png'));
  assert.equal(attachment.filename, 'invite નિમંત્રણ.png');
  await draft(s, '', { attachment });
  await finished(await send(s));
  assert.equal(wa.sent[0].text, '');
  assert.equal(wa.sent[0].attachment?.mime, 'image/png');
  await api('POST', '/api/attachments', file('hello', 'fake.png'), 400);
});

test('deselected people get nothing', async () => {
  const s = await makeSheet(FIVE);
  await draft(s, 'x');
  await api('PUT', `/api/sheets/${s.id}/selection`, { ids: [s.people[1].id], selected: false });
  await finished(await send(s));
  assert.equal(wa.sent.length, 4);
  assert.ok(!wa.sent.some((m) => m.waId.startsWith('919876543212')));
});

test('failed can be retried; unclear is never resent in bulk', async () => {
  const s = await makeSheet('Name,Phone\nA,9876543211\nBad,9876543213\nMaybe,9876543217\n');
  await draft(s, 'x');
  const id = await send(s);
  const done = await finished(id);
  assert.deepEqual(done.recipients.map((r) => r.status), ['sent', 'failed', 'unclear']);

  await api('POST', `/api/sends/${id}/retry`, { from: 'unclear' }, 400);
  wa.outcome = (m) => ({ status: 'sent', messageId: m.waId, error: null });
  await api('POST', `/api/sends/${id}/retry`, { from: 'failed' });
  await until(() => sendAt(id), (x) => x.status === 'completed' && x.counts.sent === 2);
  assert.equal(wa.sent.length, 4);

  wa.emit('ack', 'id-919876543217@c.us');
  assert.equal((await sendAt(id)).counts.sent, 3, 'late confirmation settles unclear');
});

test('pause, resume and impatient clicking never send twice', async () => {
  const s = await makeSheet(FIVE);
  await draft(s, 'x');
  const release = hold();
  const id = await send(s);
  await until(() => wa.sent.length, (n) => n === 1);
  for (let i = 0; i < 3; i++) { await api('POST', `/api/sends/${id}/pause`); await api('POST', `/api/sends/${id}/resume`); }
  await api('POST', `/api/sheets/${s.id}/send`, { expected: 5 }, 409);
  release();
  await finished(id);
  assert.equal(wa.sent.length, 5);
  assert.equal(new Set(wa.sent.map((m) => m.waId)).size, 5);
});

test('stop leaves the rest unsent, and they can be sent later', async () => {
  const s = await makeSheet(FIVE);
  await draft(s, 'x');
  const release = hold();
  const id = await send(s);
  await until(() => wa.sent.length, (n) => n === 1);
  await api('POST', `/api/sends/${id}/stop`);
  release();
  const stopped = await until(() => sendAt(id), (x) => x.counts.sent === 1);
  assert.equal(stopped.status, 'stopped');
  assert.equal(stopped.counts.not_sent, 4);
  await api('POST', `/api/sends/${id}/retry`, { from: 'not_sent' });
  await finished(id);
  assert.equal(wa.sent.length, 5);
});

test('disconnect pauses, reconnect carries on with whoever is left', async () => {
  const s = await makeSheet(FIVE);
  await draft(s, 'x');
  const normal = wa.outcome;
  wa.outcome = (m) => { if (wa.sent.length === 2) wa.goOffline(); return normal(m); };
  const id = await send(s);
  const paused = await until(() => sendAt(id), (x) => x.status === 'paused');
  assert.match(paused.pauseReason!, /disconnected/);
  assert.equal(paused.counts.sent, 2);
  wa.goOnline();
  await finished(id);
  assert.equal(new Set(wa.sent.map((m) => m.waId)).size, 5);
  assert.equal(wa.sent.length, 5);
});

test('three problems in a row pause the send', async () => {
  const s = await makeSheet(FIVE);
  await draft(s, 'x');
  wa.outcome = (): Outcome => { throw new Error('boom'); };
  const id = await send(s);
  const paused = await until(() => sendAt(id), (x) => x.status === 'paused');
  assert.equal(paused.counts.unclear, 3);
  assert.equal(paused.counts.pending, 2);
});

test('a crash mid-message becomes unclear and waits for the user', async () => {
  const s = await makeSheet(FIVE);
  await draft(s, 'x');
  const id = store.createSend((await api<Sheet>('GET', `/api/sheets/${s.id}`)), (await plan(s)).recipients);
  store.setResult(store.nextRecipient(id)!.id, 'sending');
  store.recover();
  const x = await sendAt(id);
  assert.equal(x.status, 'paused');
  assert.deepEqual([x.counts.unclear, x.counts.pending], [1, 4]);
  await api('POST', `/api/sends/${id}/resume`);
  await finished(id);
  assert.equal(wa.sent.length, 4);
});

test('editing the list or message does not change a send in progress', async () => {
  const s = await makeSheet('Name,Phone\nA,9876543211\nB,9876543212\n');
  await draft(s, 'Hi {name}');
  const release = hold();
  const id = await send(s);
  await draft(s, 'changed');
  await api('PUT', `/api/sheets/${s.id}/people/${s.people[1].id}`, { name: 'Z', phone: '9876543218' });
  await api('DELETE', `/api/sheets/${s.id}`);
  release();
  await finished(id);
  assert.deepEqual(wa.sent.map((m) => [m.waId, m.text]), [['919876543211@c.us', 'Hi A'], ['919876543212@c.us', 'Hi B']]);
});

test('a failed check is not reported as "not on WhatsApp"', async () => {
  wa.lookup = async () => { throw new Error('network'); };
  const { id } = await api('POST', '/api/sheets', file('Name,Phone\nA,9876543211\n', 'f.csv', { nameCol: 'Name', phoneCol: 'Phone' }));
  const s = await until(() => api<any>('GET', `/api/sheets/${id}`), (x) => x.stuck === 1);
  assert.equal(s.people[0].status, 'unchecked');
});

test('other websites cannot use the portal', async () => {
  const status = (headers: Record<string, string>) => new Promise<number>((resolve, reject) => {
    request(`${base}/api/sheets`, { headers }, (r) => { r.resume(); resolve(r.statusCode!); }).on('error', reject).end();
  });
  assert.equal(await status({}), 200);
  assert.equal(await status({ Origin: 'https://evil.example' }), 403);
  assert.equal(await status({ Host: 'evil.example' }), 403);
});
