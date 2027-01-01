import { useEffect, useRef, type ReactNode } from 'react';
import type { Attachment } from '../shared/types.ts';
import { size } from './lib.ts';

export const Note = ({ tone = 'info', children }: { tone?: 'info' | 'warn' | 'bad' | 'good'; children: ReactNode }) =>
  <div className={`note ${tone}`} role={tone === 'bad' ? 'alert' : 'status'}>{children}</div>;

export function Dialog({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return (
    <dialog ref={ref} onCancel={(e) => { e.preventDefault(); onClose(); }} aria-label={title}>
      <h2>{title}</h2>
      {children}
    </dialog>
  );
}

export function Confirm({ title, children, action, danger, busy, error, onConfirm, onClose }: {
  title: string; children: ReactNode; action: string; danger?: boolean; busy?: boolean; error?: string | null; onConfirm: () => void; onClose: () => void;
}) {
  return (
    <Dialog title={title} onClose={onClose}>
      <div className="stack">{children}{error && <Note tone="bad">{error}</Note>}</div>
      <div className="row end">
        <button onClick={onClose}>Cancel</button>
        <button className={danger ? 'danger' : 'primary'} disabled={busy} onClick={onConfirm}>{action}</button>
      </div>
    </Dialog>
  );
}

/** What the recipient will see, roughly as WhatsApp shows it. */
export function Bubble({ text, attachment }: { text: string; attachment: Attachment | null }) {
  const src = attachment && `/api/attachments/${attachment.id}`;
  return (
    <div className="chat">
      {!text && !attachment ? <p className="muted center">Your message will appear here.</p> : (
        <div className="bubble">
          {attachment?.mime.startsWith('image/') && <img src={src!} alt={attachment.filename} />}
          {attachment?.mime.startsWith('video/') && <video src={src!} controls preload="metadata" />}
          {attachment?.mime === 'application/pdf' && <a className="doc" href={src!} target="_blank" rel="noreferrer"><b>PDF</b><span>{attachment.filename}<small>{size(attachment.size)}</small></span></a>}
          {text && <p>{formatted(text)}</p>}
        </div>
      )}
    </div>
  );
}

/** WhatsApp's *bold*, _italic_ and ~strike~ marks. */
function formatted(text: string): ReactNode[] {
  return text.split(/(\*[^\s*][^*\n]*\*|_[^\s_][^_\n]*_|~[^\s~][^~\n]*~)/g).map((part, i) => {
    if (i % 2 === 0) return part;
    const inner = part.slice(1, -1);
    return part[0] === '*' ? <strong key={i}>{inner}</strong> : part[0] === '_' ? <em key={i}>{inner}</em> : <s key={i}>{inner}</s>;
  });
}
