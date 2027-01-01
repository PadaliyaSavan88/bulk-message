import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import type { Draft, ResultStatus } from '../shared/types.ts';
import { Checker } from './checker.ts';
import { buildPlan } from './plan.ts';
import { Sender, SendError, type SenderOptions } from './sender.ts';
import { describeTable, exportUnreachable, readTable } from './spreadsheet.ts';
import type { Store } from './store.ts';
import type { WhatsApp } from './whatsapp.ts';

class UserError extends Error { constructor(message: string, readonly status = 400) { super(message); } }

const MB = 1024 * 1024;
const KINDS: { mime: string; max: number; test: (b: Buffer) => boolean }[] = [
  { mime: 'image/jpeg', max: 16 * MB, test: (b) => b.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) },
  { mime: 'image/png', max: 16 * MB, test: (b) => b.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])) },
  { mime: 'video/mp4', max: 16 * MB, test: (b) => b.subarray(4, 8).toString('latin1') === 'ftyp' && !/^(qt|hei|mif|avif)/.test(b.subarray(8, 12).toString('latin1')) },
  { mime: 'application/pdf', max: 50 * MB, test: (b) => b.subarray(0, 5).toString('latin1') === '%PDF-' },
];

export function createApp(deps: { store: Store; wa: WhatsApp; dataDir: string; distDir: string; sender?: Partial<SenderOptions>; checkGap?: () => number }) {
  const { store, wa } = deps;
  const attachmentPath = (id: string) => path.join(deps.dataDir, 'attachments', id);

  // ── Live updates: pages are told what changed and refetch it ──────────────
  const listeners = new Set<Response>();
  const push = (event: 'connection' | 'sheets' | 'sends') => listeners.forEach((res) => res.write(`data: ${event}\n\n`));
  const checker = new Checker(store, wa, () => push('sheets'), deps.checkGap);
  const sender = new Sender(store, wa, attachmentPath, () => {
    push('sends');
    if (store.activeSend()?.status !== 'running') checker.kick();
  }, deps.sender);
  wa.on('connection', () => push('connection'));

  const app = express();
  app.disable('x-powered-by');

  // Only this Mac's own pages may use the portal; blocks other websites open in the browser.
  app.use((req, res, next) => {
    const host = (req.headers.host ?? '').replace(/:\d+$/, '');
    const origin = req.headers.origin;
    const local = (h: string) => h === 'localhost' || h === '127.0.0.1';
    const originOk = !origin || (URL.canParse(origin) && local(new URL(origin).hostname));
    if (!local(host) || !originOk || req.headers['sec-fetch-site'] === 'cross-site') return void res.status(403).send('Forbidden');
    next();
  });
  app.use(express.json({ limit: '1mb' }));

  const upload = (max: number) => multer({ storage: multer.memoryStorage(), limits: { fileSize: max, files: 1 } }).single('file');
  const fileOf = (req: Request) => {
    if (!req.file) throw new UserError('Choose a file first.');
    return { buffer: req.file.buffer, filename: Buffer.from(req.file.originalname, 'latin1').toString('utf8') };
  };
  const text = (v: unknown, max = 5_000) => (typeof v === 'string' ? v.slice(0, max) : '');
  const sheetOf = (req: Request) => {
    const sheet = store.getSheet(Number(req.params.id));
    if (!sheet) throw new UserError('That list no longer exists.', 404);
    return sheet;
  };
  const table = (req: Request) => {
    const { buffer, filename } = fileOf(req);
    try { return readTable(buffer, filename, text(req.body.worksheet)); } catch (e) { throw new UserError((e as Error).message); }
  };

  app.get('/api/events', (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write('data: connection\n\n');
    listeners.add(res);
    req.on('close', () => listeners.delete(res));
  });

  // ── Connection ────────────────────────────────────────────────────────────
  app.get('/api/connection', (_req, res) => void res.json(wa.connection));
  app.post('/api/connection/retry', (_req, res) => { void wa.start(); res.json({}); });
  app.post('/api/connection/disconnect', async (_req, res) => {
    if (store.activeSend()?.status === 'running') throw new UserError('Pause or stop the send first.', 409);
    void wa.disconnect();
    res.json({});
  });

  // ── Lists ─────────────────────────────────────────────────────────────────
  app.get('/api/sheets', (_req, res) => void res.json(store.listSheets()));
  app.post('/api/sheets/parse', upload(10 * MB), (req, res) => void res.json(describeTable(table(req))));
  app.post('/api/sheets', upload(10 * MB), (req, res) => {
    const t = table(req);
    const phoneCol = text(req.body.phoneCol);
    const nameCol = text(req.body.nameCol) || null;
    if (!t.columns.includes(phoneCol)) throw new UserError('Choose the column with the mobile numbers.');
    if (nameCol && (!t.columns.includes(nameCol) || nameCol === phoneCol)) throw new UserError('Choose a different column for the names.');
    const id = store.createSheet({ name: text(req.body.name, 100).trim() || 'Untitled list', columns: t.columns, nameCol, phoneCol, rows: t.rows });
    checker.kick();
    push('sheets');
    res.status(201).json({ id });
  });
  app.get('/api/sheets/:id', (req, res) => void res.json({ ...sheetOf(req), stuck: checker.stuck }));
  app.patch('/api/sheets/:id', (req, res) => {
    const name = text(req.body.name, 100).trim();
    if (!name) throw new UserError('Give the list a name.');
    store.renameSheet(sheetOf(req).id, name); push('sheets'); res.json({});
  });
  app.delete('/api/sheets/:id', (req, res) => { store.deleteSheet(sheetOf(req).id); push('sheets'); res.json({}); });
  app.post('/api/sheets/:id/recheck', (req, res) => { store.forgetChecks(sheetOf(req).id); checker.retryAll(); push('sheets'); res.json({}); });
  app.get('/api/sheets/:id/unreachable.xlsx', (req, res) => {
    const sheet = sheetOf(req);
    res.attachment(`${sheet.name} - not reachable.xlsx`).send(exportUnreachable(sheet.people));
  });
  app.put('/api/sheets/:id/selection', (req, res) => {
    const ids = Array.isArray(req.body.ids) ? req.body.ids.map(Number).filter(Number.isInteger) : [];
    store.setSelected(sheetOf(req).id, ids, req.body.selected === true); push('sheets'); res.json({});
  });

  const personInput = (req: Request) => {
    const name = text(req.body.name, 200).trim(), phone = text(req.body.phone, 200).trim();
    if (!phone) throw new UserError('Enter a mobile number.');
    return { name, phone };
  };
  app.post('/api/sheets/:id/people', (req, res) => {
    const { name, phone } = personInput(req);
    store.addPerson(sheetOf(req), name, phone); checker.kick(); push('sheets'); res.status(201).json({});
  });
  app.put('/api/sheets/:id/people/:personId', (req, res) => {
    const { name, phone } = personInput(req);
    store.editPerson(sheetOf(req), Number(req.params.personId), name, phone); checker.kick(); push('sheets'); res.json({});
  });
  app.delete('/api/sheets/:id/people/:personId', (req, res) => {
    store.deletePerson(sheetOf(req).id, Number(req.params.personId)); push('sheets'); res.json({});
  });

  // ── Message ───────────────────────────────────────────────────────────────
  app.post('/api/attachments', upload(50 * MB), async (req, res) => {
    const { buffer, filename } = fileOf(req);
    const kind = KINDS.find((k) => k.test(buffer));
    if (!kind) throw new UserError('Use a JPG or PNG image, an MP4 video, or a PDF.');
    if (buffer.length > kind.max) throw new UserError(`That file is too big. The limit is ${kind.max / MB} MB.`);
    const attachment = { id: randomUUID(), filename, mime: kind.mime, size: buffer.length };
    await writeFile(attachmentPath(attachment.id), buffer);
    store.addAttachment(attachment);
    res.status(201).json(attachment);
  });
  app.get('/api/attachments/:id', (req, res) => {
    const a = store.getAttachment(req.params.id);
    if (!a || !existsSync(attachmentPath(a.id))) throw new UserError('That attachment is missing.', 404);
    res.sendFile(path.resolve(attachmentPath(a.id)), { headers: { 'Content-Type': a.mime, 'X-Content-Type-Options': 'nosniff' }, dotfiles: 'allow' });
  });
  app.put('/api/sheets/:id/draft', (req, res) => {
    const sheet = sheetOf(req);
    const fallbacks = Object.fromEntries(sheet.columns.map((c) => [c, text(req.body.fallbacks?.[c], 200)]).filter(([, v]) => v));
    const draft: Draft = { text: text(req.body.text, 4_000), fallbacks, attachment: store.getAttachment(text(req.body.attachment?.id) || null) };
    store.saveDraft(sheet.id, draft);
    push('sheets');
    res.json({});
  });
  app.get('/api/sheets/:id/plan', (req, res) => void res.json(buildPlan(sheetOf(req))));
  app.post('/api/sheets/:id/test', async (req, res) => {
    const sheet = sheetOf(req);
    const self = wa.selfId();
    if (!self || wa.connection.state !== 'ready') throw new UserError('WhatsApp is not connected.', 409);
    const first = buildPlan(sheet).recipients[0];
    if (!first) throw new UserError('Select at least one person on WhatsApp first.');
    if (!first.text && !sheet.draft.attachment) throw new UserError('Write a message or add an attachment.');
    res.json(await sender.sendOne({ waId: self, text: first.text }, sheet.draft.attachment));
  });

  // ── Sends ─────────────────────────────────────────────────────────────────
  app.post('/api/sheets/:id/send', (req, res) => {
    const sheet = sheetOf(req);
    const plan = buildPlan(sheet);
    if (plan.problems.length) throw new UserError(plan.problems[0]);
    // The page says how many people it showed; if that changed, look again before sending.
    if (req.body.expected !== plan.recipients.length) throw new UserError('The list just changed. Check the numbers and try again.', 409);
    res.status(201).json({ id: sender.start(sheet, plan.recipients) });
  });
  app.get('/api/sends', (_req, res) => void res.json(store.listSends()));
  app.get('/api/sends/:id', (req, res) => {
    const send = store.getSend(Number(req.params.id));
    if (!send) throw new UserError('That send no longer exists.', 404);
    res.json(send);
  });
  app.post('/api/sends/:id/pause', (req, res) => { sender.pause(Number(req.params.id)); res.json({}); });
  app.post('/api/sends/:id/resume', (req, res) => { sender.resume(Number(req.params.id)); res.json({}); });
  app.post('/api/sends/:id/stop', (req, res) => { sender.stop(Number(req.params.id)); res.json({}); });
  app.post('/api/sends/:id/retry', (req, res) => {
    const from: ResultStatus = req.body.from;
    if (!['failed', 'not_sent'].includes(from)) throw new UserError('Nothing to retry.');
    sender.retry(Number(req.params.id), [from]); res.json({});
  });
  app.post('/api/sends/:id/recipients/:rid/resolve', (req, res) => {
    const id = Number(req.params.id), rid = Number(req.params.rid);
    const r = store.getSend(id)?.recipients.find((x) => x.id === rid);
    if (r?.status !== 'unclear') throw new UserError("That message isn't unclear any more.", 409);
    if (req.body.action === 'sent') { store.setResult(rid, 'sent'); push('sends'); }
    else if (req.body.action === 'again') sender.retry(id, ['unclear'], rid);
    else throw new UserError('Unknown action.');
    res.json({});
  });

  app.use('/api', (_req, res) => void res.status(404).json({ error: 'Not found' }));
  app.use(express.static(deps.distDir));

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof UserError) return void res.status(err.status).json({ error: err.message });
    if (err instanceof SendError) return void res.status(409).json({ error: err.message });
    if (err instanceof multer.MulterError) return void res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'That file is too big.' : err.message });
    console.error(err);
    res.status(500).json({ error: 'Something went wrong in the app. Check the Terminal window for details.' });
  });
  return app;
}
