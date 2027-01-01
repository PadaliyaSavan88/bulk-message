import { execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import QRCode from 'qrcode';
import wweb from 'whatsapp-web.js';
import type { Connection } from '../shared/types.ts';

const { Client, LocalAuth, MessageMedia } = wweb;

export interface Outgoing { waId: string; text: string; attachment: { path: string; filename: string; mime: string } | null }
export type Outcome = { status: 'sent' | 'failed' | 'unclear'; messageId: string | null; error: string | null };

/** Emits 'connection' on any change, 'ready' when usable, 'ack' (messageId) when WhatsApp's server accepts a message. */
export interface WhatsApp extends EventEmitter {
  readonly connection: Connection;
  start(): Promise<void>;
  /** Logs out if possible, forgets the saved login and shows a new QR code. Works from any state. */
  reset(): Promise<void>;
  close(): Promise<void>;
  online(): Promise<boolean>;
  /** The WhatsApp ID for a +E.164 number, or null if it has no account. */
  lookup(number: string): Promise<string | null>;
  send(message: Outgoing): Promise<Outcome>;
  selfId(): string | null;
}

export const ACK_TIMEOUT_MS = 60_000;
const HEARTBEAT_MS = 5_000;
/** WhatsApp Web sometimes doesn't load in time, mostly after several quick starts. Waits before each automatic retry. */
const RETRY_WAITS_MS = [5_000, 20_000];
const OPEN_LIMIT_MS = 75_000;
const isTimeout = (error: string) => /timeout|exceeded|timed out/i.test(error);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e)).split('\n')[0];

/**
 * Closes any Chrome still using this profile, left behind when the app was killed or crashed.
 * Matches on our own profile folder, so the user's normal Chrome is never touched.
 */
async function closeLeftoverChrome(profile: string) {
  const find = async () => {
    const { stdout } = await promisify(execFile)('ps', ['-axww', '-o', 'pid=,command='], { maxBuffer: 32 * 1024 * 1024 });
    return stdout.split('\n').filter((line) => `${line} `.includes(`--user-data-dir=${profile} `)).map((line) => parseInt(line, 10));
  };
  const signal = (pids: number[], name: NodeJS.Signals) => pids.forEach((pid) => { try { process.kill(pid, name); } catch { /* already gone */ } });
  try {
    let pids = await find();
    if (pids.length === 0) return;
    console.log('Closing a WhatsApp browser left over from last time.');
    signal(pids, 'SIGTERM'); // Lets Chrome save the login.
    for (let i = 0; i < 20 && pids.length; i++) { await sleep(250); pids = await find(); }
    signal(pids, 'SIGKILL');
    if (pids.length) await sleep(500);
  } catch (e) {
    console.warn('Could not look for a leftover browser:', messageOf(e));
  }
}

export class WhatsAppWeb extends EventEmitter implements WhatsApp {
  connection: Connection = { state: 'starting', qr: null, account: null, error: null, demo: false };
  private client: InstanceType<typeof Client> | null = null;
  private heartbeat: NodeJS.Timeout | null = null;
  private acks = new Map<string, number>();
  private closing = false;
  private attempt = 0;
  private forget = false;
  private cleaning: Promise<void> = Promise.resolve();
  /** Where LocalAuth keeps the login. */
  private profile: string;
  /** Exists while a QR code is waiting to be scanned, so there is no login worth keeping. */
  private unscanned: string;

  constructor(private dataPath: string) { super(); this.profile = path.resolve(dataPath, 'session'); this.unscanned = path.resolve(dataPath, 'awaiting-scan'); }

  private update(patch: Partial<Connection>) {
    this.connection = { ...this.connection, ...patch };
    this.emit('connection');
  }

  start() { return this.open(false); }

  async reset() {
    const client = this.client;
    if (client && this.connection.account) {
      // Also removes this Mac from the phone's linked devices. Don't wait forever if WhatsApp is unreachable.
      await Promise.race([client.logout().catch((e) => console.error('Logout:', messageOf(e))), sleep(10_000)]);
    }
    await this.open(true);
  }

  private async open(forgetLogin: boolean, tries = 0) {
    const attempt = ++this.attempt;
    this.forget ||= forgetLogin;
    this.update({ state: 'starting', qr: null, account: null, error: null });
    await this.cleanUp();
    // A newer start or reset has taken over.
    if (this.closing || attempt !== this.attempt) return;
    // WhatsApp often fails to load again in a profile that was opened but never scanned.
    if (this.forget || existsSync(this.unscanned)) {
      try {
        await rm(this.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      } catch (e) {
        if (attempt === this.attempt) this.update({ state: 'error', error: `The saved login couldn't be removed: ${messageOf(e)}` });
        return;
      }
      if (this.closing || attempt !== this.attempt) return;
      this.forget = false;
    }

    const client = new Client({
      authStrategy: new LocalAuth({ dataPath: this.dataPath }),
      webVersionCache: { type: 'local', path: `${this.dataPath}/web-cache` } as any,
      puppeteer: { headless: process.env.SHOW_BROWSER !== '1', executablePath: process.env.CHROME_PATH || undefined,
        // server/index.ts closes the browser itself, so progress is saved first.
        handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false },
    });
    this.client = client;
    // Events from a client we've already replaced must not change the state.
    const on = (event: string, fn: (...args: any[]) => void) =>
      client.on(event as any, (...args: any[]) => { if (this.client === client) fn(...args); });

    on('qr', async (code: string) => {
      writeFileSync(this.unscanned, '');
      const qr = await QRCode.toDataURL(code, { width: 560, margin: 1 });
      if (this.client === client) this.update({ state: 'qr', qr, account: null, error: null });
    });
    on('authenticated', () => { rmSync(this.unscanned, { force: true }); this.update({ state: 'linking', qr: null }); });
    on('auth_failure', (e) => this.update({ state: 'error', qr: null, error: `WhatsApp refused the login: ${e}` }));
    on('ready', () => {
      this.update({ state: 'ready', qr: null, error: null, account: { name: client.info.pushname || 'WhatsApp', number: `+${client.info.wid.user}` } });
      this.watch(client);
      this.emit('ready');
    });
    on('message_ack', (msg: wweb.Message, ack: number) => this.recordAck(msg.id._serialized, ack));
    on('disconnected', () => {
      this.update({ state: 'starting', qr: null, account: null });
      // Give the library a moment to clear the old login before starting over.
      setTimeout(() => { if (this.client === client) void this.start(); }, 3_000);
    });

    let limit: NodeJS.Timeout | undefined;
    try {
      // The library itself waits forever if the page never finishes loading.
      await Promise.race([
        client.initialize(),
        new Promise((_, reject) => { limit = setTimeout(() => reject(new Error('Opening timed out')), OPEN_LIMIT_MS); }),
      ]);
    } catch (e) {
      const current = () => this.client === client && attempt === this.attempt && !this.closing;
      const error = messageOf(e);
      if (!current()) return;
      if (isTimeout(error) && tries < RETRY_WAITS_MS.length) {
        console.log('WhatsApp took too long to open. Trying again shortly.');
        await sleep(RETRY_WAITS_MS[tries]);
        if (current()) await this.open(false, tries + 1);
        return;
      }
      this.update({
        state: 'error', qr: null,
        error: isTimeout(error) ? "WhatsApp took too long to open. Check this Mac's internet, wait a minute, then try again."
          : /already running/i.test(error) ? 'An earlier WhatsApp browser is still open and could not be closed. Restart this Mac, then try again.' : error,
      });
    } finally {
      clearTimeout(limit);
    }
  }

  private recordAck(id: string, ack: number) {
    this.acks.set(id, ack);
    if (this.acks.size > 2_000) this.acks.delete(this.acks.keys().next().value!);
    this.emit('ack-change', id);
    if (ack >= 1) this.emit('ack', id);
  }

  private watch(client: InstanceType<typeof Client>) {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = setInterval(async () => {
      if (this.client !== client) return;
      if (!client.pupBrowser?.connected) return void this.start();
      const up = await this.online();
      if (this.client !== client) return;
      if (up && this.connection.state === 'offline') { this.update({ state: 'ready' }); this.emit('ready'); }
      if (!up && this.connection.state === 'ready') this.update({ state: 'offline' });
    }, HEARTBEAT_MS);
  }

  private async teardown() {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
    const old = this.client;
    this.client = null;
    await old?.destroy().catch(() => {});
  }

  async close() { this.closing = true; await this.cleanUp(); }

  /** One at a time: a slow clean-up must never close the browser a newer attempt just opened. */
  private cleanUp() {
    this.cleaning = this.cleaning.then(async () => { await this.teardown(); await closeLeftoverChrome(this.profile); });
    return this.cleaning;
  }

  async online() {
    try { return (await this.client?.getState()) === 'CONNECTED'; } catch { return false; }
  }

  async lookup(number: string) {
    if (!this.client) throw new Error('WhatsApp is not connected.');
    const id = await this.client.getNumberId(number.replace(/^\+/, ''));
    return id?._serialized ?? null;
  }

  selfId() { return this.connection.account ? this.client?.info.wid._serialized ?? null : null; }

  async send({ waId, text, attachment }: Outgoing): Promise<Outcome> {
    const client = this.client;
    if (!client) return { status: 'failed', messageId: null, error: 'WhatsApp is not connected.' };

    let media: wweb.MessageMedia | null = null;
    if (attachment) {
      try {
        media = MessageMedia.fromFilePath(attachment.path);
        media.mimetype = attachment.mime;
        media.filename = attachment.filename;
      } catch {
        return { status: 'failed', messageId: null, error: 'The attachment file is missing.' };
      }
    }

    let id: string;
    try {
      // sendSeen would mark the family's unread messages as read.
      const sent = await client.sendMessage(waId, media ?? text, { sendSeen: false, ...(media && text ? { caption: text } : {}) });
      if (!sent) return { status: 'unclear', messageId: null, error: 'WhatsApp gave no answer for this message.' };
      id = sent.id._serialized;
      if (!this.acks.has(id)) this.acks.set(id, sent.ack ?? 0);
    } catch (e) {
      const error = messageOf(e);
      // Thrown while opening the chat, before anything is sent.
      if (/No LID for user/i.test(error)) return { status: 'failed', messageId: null, error: "WhatsApp couldn't open a chat with this number." };
      return { status: 'unclear', messageId: null, error };
    }

    // sendMessage only means "queued in the browser". Wait for the server to accept it.
    const ack = await this.waitForAck(id);
    if (ack >= 1) return { status: 'sent', messageId: id, error: null };
    if (ack < 0) return { status: 'failed', messageId: id, error: 'WhatsApp rejected this message.' };
    return { status: 'unclear', messageId: id, error: "WhatsApp hasn't confirmed this message." };
  }

  private async waitForAck(id: string): Promise<number> {
    const current = () => this.acks.get(id) ?? 0;
    const deadline = Date.now() + ACK_TIMEOUT_MS;
    while (current() === 0 && Date.now() < deadline) {
      await new Promise<void>((resolve) => {
        const done = () => { clearTimeout(timer); this.off('ack-change', listener); resolve(); };
        const listener = (changed: string) => { if (changed === id) done(); };
        const timer = setTimeout(done, 2_000);
        this.on('ack-change', listener);
      });
      if (current() === 0) {
        const fresh = await this.client?.getMessageById(id).catch(() => null);
        if (fresh?.ack) this.acks.set(id, fresh.ack);
      }
    }
    return current();
  }
}

/** Stand-in for tests and `npm run demo`. Never contacts WhatsApp. */
export class FakeWhatsApp extends EventEmitter implements WhatsApp {
  connection: Connection = { state: 'starting', qr: null, account: null, error: null, demo: true };
  sent: Outgoing[] = [];
  outcome: (m: Outgoing) => Outcome | Promise<Outcome> = (m) =>
    /13@/.test(m.waId) ? { status: 'failed', messageId: null, error: 'WhatsApp rejected this message.' }
    : /17@/.test(m.waId) ? { status: 'unclear', messageId: `id-${m.waId}`, error: "WhatsApp hasn't confirmed this message." }
    : { status: 'sent', messageId: `id-${m.waId}`, error: null };

  constructor(private delay = 0) { super(); }
  private set(patch: Partial<Connection>) { this.connection = { ...this.connection, ...patch }; this.emit('connection'); }
  async start() {
    if (this.delay) {
      this.set({ state: 'qr', account: null, qr: await QRCode.toDataURL('DEMO ONLY - not a WhatsApp code', { width: 560, margin: 1 }) });
      await sleep(this.delay * 8);
    }
    this.goOnline();
  }
  goOnline() { this.set({ state: 'ready', qr: null, account: { name: 'Demo account', number: '+919999999999' } }); this.emit('ready'); }
  goOffline() { this.set({ state: 'offline' }); }
  async reset() { this.set({ state: 'starting', account: null, error: null }); void this.start(); }
  async close() {}
  async online() { return this.connection.state === 'ready'; }
  async lookup(number: string) { await sleep(this.delay / 4); return number.endsWith('0') ? null : `${number.slice(1)}@c.us`; }
  async send(m: Outgoing) { await sleep(this.delay); this.sent.push(m); return this.outcome(m); }
  selfId() { return this.connection.account ? '919999999999@c.us' : null; }
}
