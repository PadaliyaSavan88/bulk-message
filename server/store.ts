import Database from 'better-sqlite3';
import type {
  Attachment, Draft, Person, PlannedRecipient, ResultStatus, Send, SendRecipient, SendStatus, SendSummary, Sheet, SheetSummary,
} from '../shared/types.ts';
import { parseNumbers } from './phone.ts';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS attachments (id TEXT PRIMARY KEY, filename TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS sheets (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, columns TEXT NOT NULL, name_col TEXT, phone_col TEXT NOT NULL,
  text TEXT NOT NULL DEFAULT '', fallbacks TEXT NOT NULL DEFAULT '{}', attachment_id TEXT REFERENCES attachments(id),
  created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS people (
  id INTEGER PRIMARY KEY, sheet_id INTEGER NOT NULL REFERENCES sheets(id) ON DELETE CASCADE,
  name TEXT NOT NULL, phone_raw TEXT NOT NULL, numbers TEXT NOT NULL, data TEXT NOT NULL, selected INTEGER NOT NULL DEFAULT 1);
CREATE INDEX IF NOT EXISTS people_sheet ON people(sheet_id);
CREATE TABLE IF NOT EXISTS numbers (number TEXT PRIMARY KEY, wa_id TEXT, checked_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sends (
  id INTEGER PRIMARY KEY, sheet_name TEXT NOT NULL, text TEXT NOT NULL, attachment_id TEXT REFERENCES attachments(id),
  status TEXT NOT NULL, pause_reason TEXT, created_at TEXT NOT NULL, finished_at TEXT);
CREATE TABLE IF NOT EXISTS send_recipients (
  id INTEGER PRIMARY KEY, send_id INTEGER NOT NULL REFERENCES sends(id) ON DELETE CASCADE,
  name TEXT NOT NULL, number TEXT NOT NULL, wa_id TEXT NOT NULL, text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', error TEXT, message_id TEXT, attempted_at TEXT);
CREATE INDEX IF NOT EXISTS recipients_send ON send_recipients(send_id, status);
CREATE INDEX IF NOT EXISTS recipients_message ON send_recipients(message_id);
`;

type Row = Record<string, any>;
const now = () => new Date().toISOString();

export interface QueuedRecipient { id: number; sendId: number; name: string; number: string; waId: string; text: string }

export class Store {
  private db: Database.Database;

  constructor(file: string) {
    this.db = new Database(file);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    this.db.exec(SCHEMA);
  }

  close() { this.db.close(); }
  private all(sql: string, ...args: unknown[]) { return this.db.prepare(sql).all(...args) as Row[]; }
  private get(sql: string, ...args: unknown[]) { return this.db.prepare(sql).get(...args) as Row | undefined; }
  private run(sql: string, ...args: unknown[]) { return this.db.prepare(sql).run(...args); }

  // ── Sheets ────────────────────────────────────────────────────────────────
  createSheet(input: { name: string; columns: string[]; nameCol: string | null; phoneCol: string; rows: string[][] }): number {
    return this.db.transaction(() => {
      const id = Number(this.run(
        'INSERT INTO sheets (name, columns, name_col, phone_col, created_at) VALUES (?, ?, ?, ?, ?)',
        input.name, JSON.stringify(input.columns), input.nameCol, input.phoneCol, now()).lastInsertRowid);
      for (const row of input.rows) {
        this.insertPerson(id, input.nameCol, input.phoneCol, Object.fromEntries(input.columns.map((c, i) => [c, row[i] ?? ''])));
      }
      return id;
    })();
  }

  private insertPerson(sheetId: number, nameCol: string | null, phoneCol: string, data: Record<string, string>) {
    const phone = data[phoneCol] ?? '';
    return Number(this.run('INSERT INTO people (sheet_id, name, phone_raw, numbers, data) VALUES (?, ?, ?, ?, ?)',
      sheetId, nameCol ? data[nameCol].trim() : '', phone, JSON.stringify(parseNumbers(phone)), JSON.stringify(data)).lastInsertRowid);
  }

  listSheets(): SheetSummary[] {
    return this.all('SELECT id, name, created_at FROM sheets ORDER BY id DESC').map((s) => {
      const people = this.people(s.id);
      return { id: s.id, name: s.name, createdAt: s.created_at, total: people.length, on: people.filter((p) => p.status === 'on').length };
    });
  }

  getSheet(id: number): Sheet | null {
    const s = this.get('SELECT * FROM sheets WHERE id = ?', id);
    if (!s) return null;
    return {
      id: s.id, name: s.name, columns: JSON.parse(s.columns), nameCol: s.name_col, phoneCol: s.phone_col, people: this.people(id),
      draft: { text: s.text, fallbacks: JSON.parse(s.fallbacks), attachment: this.getAttachment(s.attachment_id) },
    };
  }

  renameSheet(id: number, name: string) { this.run('UPDATE sheets SET name = ? WHERE id = ?', name, id); }
  deleteSheet(id: number) { this.run('DELETE FROM sheets WHERE id = ?', id); }
  saveDraft(id: number, d: Draft) {
    this.run('UPDATE sheets SET text = ?, fallbacks = ?, attachment_id = ? WHERE id = ?', d.text, JSON.stringify(d.fallbacks), d.attachment?.id ?? null, id);
  }

  private people(sheetId: number): Person[] {
    const known = new Map(this.all(
      'SELECT number, wa_id FROM numbers WHERE number IN (SELECT j.value FROM people p, json_each(p.numbers) j WHERE p.sheet_id = ?)', sheetId)
      .map((n) => [n.number as string, n.wa_id as string | null]));
    return this.all('SELECT * FROM people WHERE sheet_id = ? ORDER BY id', sheetId).map((p) => {
      const numbers: string[] = JSON.parse(p.numbers);
      // First number on WhatsApp wins, but only once every number before it is checked.
      const decisive = numbers.find((n) => !known.has(n) || known.get(n));
      const waId = decisive ? known.get(decisive) ?? null : null;
      const status = numbers.length === 0 ? 'invalid' : !decisive ? 'not_on' : waId ? 'on' : 'unchecked';
      return {
        id: p.id, name: p.name, phoneRaw: p.phone_raw, numbers, number: waId ? decisive! : null, waId, status,
        selected: p.selected === 1, data: JSON.parse(p.data),
      };
    });
  }

  addPerson(sheet: Sheet, name: string, phone: string) {
    const data = Object.fromEntries(sheet.columns.map((c) => [c, '']));
    if (sheet.nameCol) data[sheet.nameCol] = name;
    data[sheet.phoneCol] = phone;
    const id = this.insertPerson(sheet.id, sheet.nameCol, sheet.phoneCol, data);
    this.run('UPDATE people SET name = ? WHERE id = ?', name.trim(), id);
  }

  editPerson(sheet: Sheet, personId: number, name: string, phone: string) {
    const person = sheet.people.find((p) => p.id === personId);
    if (!person) return;
    const data = { ...person.data, [sheet.phoneCol]: phone };
    if (sheet.nameCol) data[sheet.nameCol] = name;
    this.run('UPDATE people SET name = ?, phone_raw = ?, numbers = ?, data = ? WHERE id = ?',
      name.trim(), phone, JSON.stringify(parseNumbers(phone)), JSON.stringify(data), personId);
  }

  deletePerson(sheetId: number, personId: number) { this.run('DELETE FROM people WHERE id = ? AND sheet_id = ?', personId, sheetId); }

  setSelected(sheetId: number, ids: number[], selected: boolean) {
    const stmt = this.db.prepare('UPDATE people SET selected = ? WHERE id = ? AND sheet_id = ?');
    this.db.transaction(() => ids.forEach((id) => stmt.run(selected ? 1 : 0, id, sheetId)))();
  }

  // ── Number checks ─────────────────────────────────────────────────────────
  uncheckedNumbers(): string[] {
    return this.all('SELECT DISTINCT j.value AS number FROM people p, json_each(p.numbers) j WHERE j.value NOT IN (SELECT number FROM numbers) ORDER BY p.id')
      .map((r) => r.number);
  }
  saveCheck(number: string, waId: string | null) {
    this.run('INSERT OR REPLACE INTO numbers (number, wa_id, checked_at) VALUES (?, ?, ?)', number, waId, now());
  }
  forgetChecks(sheetId: number) {
    this.run('DELETE FROM numbers WHERE number IN (SELECT j.value FROM people p, json_each(p.numbers) j WHERE p.sheet_id = ?)', sheetId);
  }

  // ── Attachments ───────────────────────────────────────────────────────────
  addAttachment(a: Attachment) { this.run('INSERT INTO attachments VALUES (?, ?, ?, ?)', a.id, a.filename, a.mime, a.size); }
  getAttachment(id: string | null): Attachment | null {
    return id ? (this.get('SELECT id, filename, mime, size FROM attachments WHERE id = ?', id) as Attachment | undefined) ?? null : null;
  }

  // ── Sends ─────────────────────────────────────────────────────────────────
  createSend(sheet: Sheet, recipients: PlannedRecipient[]): number {
    return this.db.transaction(() => {
      const id = Number(this.run("INSERT INTO sends (sheet_name, text, attachment_id, status, created_at) VALUES (?, ?, ?, 'running', ?)",
        sheet.name, sheet.draft.text, sheet.draft.attachment?.id ?? null, now()).lastInsertRowid);
      for (const r of recipients) {
        this.run('INSERT INTO send_recipients (send_id, name, number, wa_id, text) VALUES (?, ?, ?, ?, ?)', id, r.name, r.number, r.waId, r.text);
      }
      return id;
    })();
  }

  private summary(s: Row): SendSummary {
    const counts: Record<ResultStatus, number> = { pending: 0, sending: 0, sent: 0, failed: 0, unclear: 0, not_sent: 0 };
    for (const c of this.all('SELECT status, COUNT(*) AS n FROM send_recipients WHERE send_id = ? GROUP BY status', s.id)) counts[c.status as ResultStatus] = c.n;
    return {
      id: s.id, sheetName: s.sheet_name, text: s.text, attachment: this.getAttachment(s.attachment_id), status: s.status,
      pauseReason: s.pause_reason, createdAt: s.created_at, finishedAt: s.finished_at, counts,
    };
  }

  listSends(): SendSummary[] { return this.all('SELECT * FROM sends ORDER BY id DESC').map((s) => this.summary(s)); }
  getSend(id: number): Send | null {
    const s = this.get('SELECT * FROM sends WHERE id = ?', id);
    if (!s) return null;
    const recipients = this.all('SELECT * FROM send_recipients WHERE send_id = ? ORDER BY id', id).map((r): SendRecipient => ({
      id: r.id, name: r.name, number: r.number, text: r.text, status: r.status, error: r.error, attemptedAt: r.attempted_at,
    }));
    return { ...this.summary(s), recipients };
  }
  activeSend(): SendSummary | null {
    const s = this.get("SELECT * FROM sends WHERE status IN ('running', 'paused') LIMIT 1");
    return s ? this.summary(s) : null;
  }
  setSendStatus(id: number, status: SendStatus, reason: string | null = null) {
    const finished = status === 'completed' || status === 'stopped' ? now() : null;
    this.run('UPDATE sends SET status = ?, pause_reason = ?, finished_at = ? WHERE id = ?', status, reason, finished, id);
  }

  nextRecipient(sendId: number): QueuedRecipient | null {
    const r = this.get("SELECT * FROM send_recipients WHERE send_id = ? AND status = 'pending' ORDER BY id LIMIT 1", sendId);
    return r ? { id: r.id, sendId, name: r.name, number: r.number, waId: r.wa_id, text: r.text } : null;
  }
  setResult(id: number, status: ResultStatus, error: string | null = null, messageId: string | null = null) {
    this.run('UPDATE send_recipients SET status = ?, error = ?, message_id = COALESCE(?, message_id), attempted_at = ? WHERE id = ?', status, error, messageId, now(), id);
  }
  /** Moves every recipient with one of these results back in the queue. */
  requeue(sendId: number, from: ResultStatus[], recipientId?: number): number {
    return this.run(
      `UPDATE send_recipients SET status = 'pending', error = NULL, message_id = NULL
       WHERE send_id = ? AND status IN (${from.map(() => '?').join(',')}) ${recipientId ? 'AND id = ?' : ''}`,
      sendId, ...from, ...(recipientId ? [recipientId] : [])).changes;
  }
  markRemainingNotSent(sendId: number) { this.run("UPDATE send_recipients SET status = 'not_sent' WHERE send_id = ? AND status = 'pending'", sendId); }
  /** A late acknowledgement settles a result we had to call unclear. */
  confirmLate(messageId: string): boolean {
    return this.run("UPDATE send_recipients SET status = 'sent', error = NULL WHERE message_id = ? AND status = 'unclear'", messageId).changes > 0;
  }

  /** After a crash or quit: nothing resumes by itself, and anything mid-flight is unclear. */
  recover() {
    this.run("UPDATE send_recipients SET status = 'unclear', error = 'The app closed while this message was going out.' WHERE status = 'sending'");
    this.run("UPDATE sends SET status = 'paused', pause_reason = 'The app was closed during this send.' WHERE status = 'running'");
  }
}
