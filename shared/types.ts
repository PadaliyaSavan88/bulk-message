export type NumberStatus = 'on' | 'not_on' | 'invalid' | 'unchecked';

export interface Person {
  id: number;
  name: string;
  phoneRaw: string;
  /** Every mobile number found in the cell, as +E.164, in order. */
  numbers: string[];
  /** The number a message would go to, once one is known to be on WhatsApp. */
  number: string | null;
  waId: string | null;
  status: NumberStatus;
  selected: boolean;
  data: Record<string, string>;
}

export interface SheetSummary {
  id: number;
  name: string;
  createdAt: string;
  total: number;
  on: number;
}

export interface Attachment { id: string; filename: string; mime: string; size: number }

export interface Draft {
  text: string;
  fallbacks: Record<string, string>;
  attachment: Attachment | null;
}

export interface Sheet {
  id: number;
  name: string;
  columns: string[];
  nameCol: string | null;
  phoneCol: string;
  people: Person[];
  draft: Draft;
}

export interface PlannedRecipient {
  personId: number;
  name: string;
  number: string;
  waId: string;
  text: string;
}

export interface Plan {
  recipients: PlannedRecipient[];
  /** Family members who share a number: the first gets the message. */
  duplicates: { number: string; kept: string; dropped: string[] }[];
  /** Columns used in the text that are blank for some recipients. */
  blanks: { column: string; people: string[]; fallback: string }[];
  /** Selected, but their number has not been checked yet. */
  unchecked: number;
  /** Reasons the send cannot start. */
  problems: string[];
}

export type SendStatus = 'running' | 'paused' | 'stopped' | 'completed';
export type ResultStatus = 'pending' | 'sending' | 'sent' | 'failed' | 'unclear' | 'not_sent';

export interface SendRecipient {
  id: number;
  name: string;
  number: string;
  text: string;
  status: ResultStatus;
  error: string | null;
  attemptedAt: string | null;
}

export interface SendSummary {
  id: number;
  sheetName: string;
  text: string;
  attachment: Attachment | null;
  status: SendStatus;
  pauseReason: string | null;
  createdAt: string;
  finishedAt: string | null;
  counts: Record<ResultStatus, number>;
}

export interface Send extends SendSummary { recipients: SendRecipient[] }

export type ConnectionState = 'starting' | 'qr' | 'linking' | 'ready' | 'offline' | 'error';

export interface Connection {
  state: ConnectionState;
  /** QR code as an image data URL. */
  qr: string | null;
  account: { name: string; number: string } | null;
  error: string | null;
  demo: boolean;
}

export interface ParsedUpload {
  worksheets: string[];
  worksheet: string;
  columns: string[];
  rowCount: number;
  sample: string[][];
  guess: { nameCol: string | null; phoneCol: string | null };
}
