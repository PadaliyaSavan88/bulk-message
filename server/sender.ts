import { spawn, type ChildProcess } from 'node:child_process';
import type { PlannedRecipient, ResultStatus, Sheet } from '../shared/types.ts';
import type { Store } from './store.ts';
import type { Outcome, Outgoing, WhatsApp } from './whatsapp.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const MAX_PROBLEMS_IN_A_ROW = 3;

export interface SenderOptions { gap: () => number; offlineGraceMs: number; keepAwake: boolean }
const DEFAULTS: SenderOptions = { gap: () => 6_000 + Math.random() * 4_000, offlineGraceMs: 30_000, keepAwake: process.platform === 'darwin' };

export class SendError extends Error {}

/** Runs at most one send at a time. The database is the source of truth, so a crash never loses or repeats progress. */
export class Sender {
  private looping = false;
  /** Set when a lost connection paused the send: which account may carry on by itself. */
  private resumeFor: { sendId: number; account: string } | null = null;
  private opts: SenderOptions;

  constructor(
    private store: Store, private wa: WhatsApp, private pathOf: (attachmentId: string) => string,
    private changed: () => void, opts: Partial<SenderOptions> = {},
  ) {
    this.opts = { ...DEFAULTS, ...opts };
    wa.on('ready', () => {
      const send = this.store.activeSend();
      if (send && this.resumeFor?.sendId === send.id && this.resumeFor.account === this.wa.connection.account?.number) this.resume(send.id);
    });
    wa.on('ack', (id: string) => { if (this.store.confirmLate(id)) this.changed(); });
  }

  start(sheet: Sheet, recipients: PlannedRecipient[]): number {
    this.assertReady();
    if (this.store.activeSend()) throw new SendError('Another send is still in progress. Finish or stop it first.');
    const id = this.store.createSend(sheet, recipients);
    this.run(id);
    return id;
  }

  pause(id: number) {
    if (this.store.activeSend()?.id !== id) return;
    this.resumeFor = null;
    this.store.setSendStatus(id, 'paused');
    this.changed();
  }

  resume(id: number) {
    this.assertReady();
    if (this.store.activeSend()?.id !== id) throw new SendError('That send is already finished.');
    this.run(id);
  }

  stop(id: number) {
    if (this.store.activeSend()?.id !== id) return;
    this.resumeFor = null;
    this.store.markRemainingNotSent(id);
    this.store.setSendStatus(id, 'stopped');
    this.changed();
  }

  /** Puts recipients back in the queue. Unclear ones only go again when asked for individually. */
  retry(id: number, from: ResultStatus[], recipientId?: number) {
    this.assertReady();
    const active = this.store.activeSend();
    if (active && active.id !== id) throw new SendError('Another send is still in progress. Finish or stop it first.');
    if (from.includes('unclear') && !recipientId) throw new SendError('Unclear messages can only be sent again one at a time.');
    if (this.store.requeue(id, from, recipientId) === 0) throw new SendError('There is nobody left to send to.');
    this.run(id);
  }

  async sendOne(message: Omit<Outgoing, 'attachment'>, attachment: { id: string; filename: string; mime: string } | null): Promise<Outcome> {
    return this.wa.send({ ...message, attachment: attachment && { ...attachment, path: this.pathOf(attachment.id) } });
  }

  private assertReady() {
    if (this.wa.connection.state !== 'ready') throw new SendError('WhatsApp is not connected.');
  }

  private run(id: number) {
    this.resumeFor = null;
    this.store.setSendStatus(id, 'running');
    this.changed();
    if (this.looping) return; // The current loop re-reads the status and carries on.
    this.looping = true;
    const awake = this.opts.keepAwake ? keepAwake() : null;
    void this.loop()
      .catch((e) => {
        console.error('Send:', e);
        const send = this.store.activeSend();
        if (send) this.store.setSendStatus(send.id, 'paused', 'Something went wrong in the app.');
      })
      .finally(() => { this.looping = false; awake?.kill(); this.changed(); });
  }

  private async loop() {
    let problems = 0;
    for (;;) {
      const send = this.store.activeSend();
      if (!send) return;
      const next = this.store.nextRecipient(send.id);
      if (!next) {
        if (send.counts.sending === 0) this.store.setSendStatus(send.id, 'completed');
        return;
      }
      if (send.status !== 'running') return;

      if (!(await this.waitOnline())) {
        // The user may have paused or stopped while we were waiting.
        const current = this.store.activeSend();
        if (current?.id === send.id && current.status === 'running') {
          this.store.setSendStatus(send.id, 'paused', 'WhatsApp disconnected. This carries on by itself when the same account reconnects.');
          const account = this.wa.connection.account?.number ?? this.lastAccount;
          if (account) this.resumeFor = { sendId: send.id, account };
        }
        return;
      }
      this.lastAccount = this.wa.connection.account?.number ?? this.lastAccount;
      if (this.store.activeSend()?.status !== 'running') continue;

      // Recorded before sending, so a crash here shows up as unclear rather than sending twice.
      this.store.setResult(next.id, 'sending');
      this.changed();
      let outcome: Outcome;
      try {
        outcome = await this.sendOne({ waId: next.waId, text: next.text }, send.attachment);
      } catch (e) {
        outcome = { status: 'unclear', messageId: null, error: e instanceof Error ? e.message : String(e) };
      }
      this.store.setResult(next.id, outcome.status, outcome.error, outcome.messageId);

      problems = outcome.status === 'sent' ? 0 : problems + 1;
      if (problems >= MAX_PROBLEMS_IN_A_ROW && this.store.activeSend()?.status === 'running' && this.store.nextRecipient(send.id)) {
        problems = 0;
        this.store.setSendStatus(send.id, 'paused', `${MAX_PROBLEMS_IN_A_ROW} messages in a row had a problem. Check WhatsApp on your phone before resuming.`);
      }
      this.changed();
      if (this.store.nextRecipient(send.id) && this.store.activeSend()?.status === 'running') await sleep(this.opts.gap());
    }
  }

  private lastAccount: string | null = null;

  private async waitOnline() {
    const deadline = Date.now() + this.opts.offlineGraceMs;
    for (;;) {
      if (this.wa.connection.state === 'ready' && (await this.wa.online())) return true;
      if (Date.now() >= deadline) return false;
      await sleep(Math.min(1_000, this.opts.offlineGraceMs));
    }
  }
}

function keepAwake(): ChildProcess | null {
  const child = spawn('caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' });
  child.on('error', () => console.warn("Couldn't keep the Mac awake."));
  return child;
}
