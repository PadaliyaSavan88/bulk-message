import type { Store } from './store.ts';
import type { WhatsApp } from './whatsapp.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const MAX_ERRORS = 3;

/** Works through unchecked numbers one at a time, whenever WhatsApp is connected and nothing is sending. */
export class Checker {
  private running = false;
  private errors = new Map<string, number>();

  constructor(private store: Store, private wa: WhatsApp, private changed: () => void, private gap: () => number = () => 700 + Math.random() * 600) {
    wa.on('ready', () => this.kick());
  }

  retryAll() { this.errors.clear(); this.kick(); }
  /** Numbers that couldn't be checked after several tries. */
  get stuck() { return [...this.errors.values()].filter((n) => n >= MAX_ERRORS).length; }

  kick() {
    if (this.running) return;
    this.running = true;
    void this.loop().catch((e) => console.error('Number check:', e)).finally(() => { this.running = false; });
  }

  private async loop() {
    for (;;) {
      if (this.wa.connection.state !== 'ready' || this.store.activeSend()?.status === 'running') return;
      const number = this.store.uncheckedNumbers().find((n) => (this.errors.get(n) ?? 0) < MAX_ERRORS);
      if (!number) return;
      try {
        this.store.saveCheck(number, await this.wa.lookup(number));
        this.errors.delete(number);
      } catch {
        // An error is not "not on WhatsApp": leave it unchecked and try again.
        this.errors.set(number, (this.errors.get(number) ?? 0) + 1);
      }
      this.changed();
      await sleep(this.gap());
    }
  }
}
