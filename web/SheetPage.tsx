import { useEffect, useMemo, useRef, useState } from 'react';
import type { Attachment, Draft, NumberStatus, Person, Plan, SendSummary, Sheet } from '../shared/types.ts';
import { findTokens, render } from '../shared/template.ts';
import { api, go, plural, size, useAction, useLive } from './lib.ts';
import { Bubble, Confirm, Dialog, Note } from './ui.tsx';

type LiveSheet = Sheet & { stuck: number };
const STATUS: Record<NumberStatus, string> = { on: 'On WhatsApp', not_on: 'Not on WhatsApp', invalid: 'Invalid number', unchecked: 'Checking' };

export function SheetPage({ id, tab, ready, active }: { id: number; tab: string; ready: boolean; active?: SendSummary }) {
  const { data, error } = useLive<LiveSheet>(`/sheets/${id}`, 'sheets');
  // Kept here so switching tabs never falls back to an older saved message.
  const [draft, setDraft] = useState<Draft | null>(null);
  const sheet = data && { ...data, draft: draft ?? data.draft };
  const [dialog, setDialog] = useState<'rename' | 'delete' | null>(null);
  const [name, setName] = useState('');
  const act = useAction();
  if (!sheet) return error ? <Note tone="bad">{error} <a href="#/">Back to lists</a></Note> : <p className="muted">Loading</p>;

  return (
    <>
      <header className="title">
        <h1>{sheet.name}</h1>
        <div className="row">
          <button className="quiet" onClick={() => { setName(sheet.name); setDialog('rename'); }}>Rename</button>
          <button className="quiet" onClick={() => setDialog('delete')}>Delete</button>
        </div>
      </header>
      <div className="tabs">
        {[['people', 'People'], ['message', 'Message'], ['send', 'Review and send']].map(([key, label], i) => (
          <a key={key} href={`#/list/${id}/${key}`} aria-current={tab === key ? 'page' : undefined}><span>{i + 1}</span>{label}</a>
        ))}
      </div>
      {tab === 'message' ? <Compose sheet={sheet} onDraft={setDraft} /> : tab === 'send' ? <Review sheet={sheet} ready={ready} active={active} /> : <People sheet={sheet} ready={ready} sending={active?.status === 'running'} />}

      {dialog === 'rename' && (
        <Confirm title="Rename list" action="Save" busy={act.busy} error={act.error} onClose={() => setDialog(null)}
          onConfirm={async () => { if (await act.run(() => api('PATCH', `/sheets/${id}`, { name }))) setDialog(null); }}>
          <label className="field">List name<input value={name} maxLength={100} onChange={(e) => setName(e.target.value)} /></label>
        </Confirm>
      )}
      {dialog === 'delete' && (
        <Confirm title="Delete this list?" action="Delete list" danger busy={act.busy} error={act.error} onClose={() => setDialog(null)}
          onConfirm={async () => { if (await act.run(() => api('DELETE', `/sheets/${id}`))) go('/'); }}>
          <p>This removes {plural(sheet.people.length, 'person', 'people')} and the message you wrote. Your original file and past sends stay.</p>
        </Confirm>
      )}
    </>
  );
}

// ── People ──────────────────────────────────────────────────────────────────
function People({ sheet, ready, sending }: { sheet: LiveSheet; ready: boolean; sending?: boolean }) {
  const [filter, setFilter] = useState<NumberStatus | 'all'>('all');
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState<Person | 'new' | null>(null);
  const act = useAction();

  const counts = useMemo(() => {
    const c: Record<NumberStatus | 'all', number> = { all: sheet.people.length, on: 0, not_on: 0, invalid: 0, unchecked: 0 };
    sheet.people.forEach((p) => c[p.status]++);
    return c;
  }, [sheet.people]);
  const q = query.trim().toLowerCase();
  const shown = sheet.people.filter((p) => (filter === 'all' || p.status === filter) &&
    (!q || Object.values(p.data).concat(p.name, p.numbers).some((v) => v.toLowerCase().includes(q))));
  const selectable = shown.filter((p) => p.status === 'on');
  const allOn = selectable.length > 0 && selectable.every((p) => p.selected);
  const selected = sheet.people.filter((p) => p.status === 'on' && p.selected).length;
  const select = (ids: number[], value: boolean) => act.run(() => api('PUT', `/sheets/${sheet.id}/selection`, { ids, selected: value }));
  const done = counts.all - counts.unchecked;

  return (
    <div className="stack">
      {counts.unchecked > 0 && (sheet.stuck > 0
        ? <Note tone="warn">Some numbers couldn't be checked. <button className="link" onClick={() => act.run(() => api('POST', `/sheets/${sheet.id}/recheck`))}>Check again</button></Note>
        : !ready ? <Note tone="warn"><a href="#/connect">Connect WhatsApp</a> to check {plural(counts.unchecked, 'number')}.</Note>
        : sending ? <Note>{plural(counts.unchecked, 'number')} will be checked when the current send finishes.</Note>
        : <div className="progress"><span>Checking numbers: {done} of {counts.all}</span><progress value={done} max={counts.all} /></div>)}
      <div className="row wrap">
        <div className="filters" role="group" aria-label="Filter by status">
          {(['all', 'on', 'not_on', 'invalid', 'unchecked'] as const).filter((k) => k === 'all' || counts[k] > 0).map((k) => (
            <button key={k} aria-pressed={filter === k} onClick={() => setFilter(k)}>{k === 'all' ? 'Everyone' : STATUS[k]} <b>{counts[k]}</b></button>
          ))}
        </div>
        <input type="search" aria-label="Search people" placeholder="Search" value={query} onChange={(e) => setQuery(e.target.value)} />
      </div>
      {act.error && <Note tone="bad">{act.error}</Note>}
      <div className="scroll tall"><table>
        <thead><tr>
          <th className="tick"><input type="checkbox" aria-label="Select everyone shown who is on WhatsApp" disabled={!selectable.length} checked={allOn} onChange={() => select(selectable.map((p) => p.id), !allOn)} /></th>
          <th>Name</th><th>Number</th><th>Status</th><th><span className="sr">Edit</span></th>
        </tr></thead>
        <tbody>
          {shown.map((p) => (
            <tr key={p.id}>
              <td className="tick"><input type="checkbox" aria-label={`Select ${p.name || p.phoneRaw}`} disabled={p.status !== 'on'} checked={p.status === 'on' && p.selected} onChange={() => select([p.id], !p.selected)} /></td>
              <td>{p.name || <span className="muted">No name</span>}</td>
              <td className="num">{p.number ?? (p.numbers.join(', ') || p.phoneRaw || <span className="muted">Blank</span>)}</td>
              <td><span className={`status ${p.status}`}>{p.status === 'unchecked' && !ready ? 'Not checked' : STATUS[p.status]}</span></td>
              <td className="right"><button className="quiet" aria-label={`Edit ${p.name || p.phoneRaw}`} onClick={() => setEditing(p)}>Edit</button></td>
            </tr>
          ))}
          {shown.length === 0 && <tr><td colSpan={5} className="muted center">Nobody matches.</td></tr>}
        </tbody>
      </table></div>
      <footer className="bar">
        <div className="row wrap">
          <button onClick={() => setEditing('new')}>Add person</button>
          <button disabled={!ready || sending || act.busy} onClick={() => act.run(() => api('POST', `/sheets/${sheet.id}/recheck`))}>Recheck numbers</button>
          {counts.not_on + counts.invalid > 0 && <a className="button" href={`/api/sheets/${sheet.id}/unreachable.xlsx`}>Download {counts.not_on + counts.invalid} not reachable</a>}
        </div>
        <div className="row"><b className="num">{selected} selected</b><a className="button primary" href={`#/list/${sheet.id}/message`}>Write message</a></div>
      </footer>
      {editing && <EditPerson sheetId={sheet.id} person={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function EditPerson({ sheetId, person, onClose }: { sheetId: number; person: Person | null; onClose: () => void }) {
  const [name, setName] = useState(person?.name ?? '');
  const [phone, setPhone] = useState(person?.phoneRaw ?? '');
  const act = useAction();
  const then = async (fn: () => Promise<unknown>) => { if (await act.run(fn)) onClose(); };
  return (
    <Dialog title={person ? 'Edit person' : 'Add person'} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void then(() => api(person ? 'PUT' : 'POST', `/sheets/${sheetId}/people${person ? `/${person.id}` : ''}`, { name, phone })); }}>
        <div className="stack">
          <label className="field">Name<input value={name} onChange={(e) => setName(e.target.value)} /></label>
          <label className="field">Mobile number<input value={phone} inputMode="tel" onChange={(e) => setPhone(e.target.value)} /></label>
          {act.error && <Note tone="bad">{act.error}</Note>}
        </div>
        <div className="row end">
          {person && <button type="button" className="quiet bad push" disabled={act.busy} onClick={() => then(() => api('DELETE', `/sheets/${sheetId}/people/${person.id}`))}>Remove from list</button>}
          <button type="button" onClick={onClose}>Cancel</button>
          <button className="primary" disabled={act.busy}>Save</button>
        </div>
      </form>
    </Dialog>
  );
}

// ── Message ─────────────────────────────────────────────────────────────────
function Compose({ sheet, onDraft }: { sheet: Sheet; onDraft: (d: Draft) => void }) {
  const draft = sheet.draft;
  const latest = useRef(draft);
  const [saved, setSaved] = useState(true);
  const act = useAction();
  const box = useRef<HTMLTextAreaElement>(null);
  const pending = useRef<Draft | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const flush = async () => {
    clearTimeout(timer.current);
    const d = pending.current;
    if (!d) return;
    pending.current = null;
    const ok = await act.run(() => api('PUT', `/sheets/${sheet.id}/draft`, d));
    if (ok && !pending.current) setSaved(true);
    if (!ok) pending.current ??= d;
  };
  const change = (patch: Partial<Draft>) => {
    const next = { ...latest.current, ...patch };
    latest.current = next;
    onDraft(next); setSaved(false);
    pending.current = next;
    clearTimeout(timer.current);
    timer.current = setTimeout(flush, 400);
  };
  useEffect(() => () => { void flush(); }, []);

  const insert = (column: string) => {
    const el = box.current!;
    const token = `{${column}}`;
    const at = el.selectionStart;
    change({ text: draft.text.slice(0, at) + token + draft.text.slice(el.selectionEnd) });
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(at + token.length, at + token.length); });
  };
  const attach = (file: File | undefined) => file && act.run(async () => {
    const form = new FormData();
    form.append('file', file);
    change({ attachment: await api<Attachment>('POST', '/attachments', form) });
  });

  const people = sheet.people.filter((p) => p.status === 'on' && p.selected);
  const { used, unknown } = findTokens(draft.text, sheet.columns);
  const blank = used.map((c) => ({ c, n: people.filter((p) => !p.data[c]?.trim()).length })).filter((b) => b.n > 0 || draft.fallbacks[b.c]);
  const sample = people[0] ?? sheet.people[0];

  return (
    <div className="split">
      <div className="stack">
        <label className="field">Message
          <textarea ref={box} rows={9} maxLength={4000} value={draft.text} placeholder="Write your message, or only attach an image." onChange={(e) => change({ text: e.target.value })} />
        </label>
        <div className="row wrap chips"><span className="muted">Insert</span>{sheet.columns.map((c) => <button key={c} onClick={() => insert(c)}>{c}</button>)}</div>
        {unknown.map((u) => <Note key={u} tone="warn">{`{${u}}`} isn't a column in this list, so it can't be filled in.</Note>)}
        {blank.map(({ c, n }) => (
          <label key={c} className="field">When {c} is blank{n > 0 && ` (${plural(n, 'person', 'people')})`}, use
            <input value={draft.fallbacks[c] ?? ''} placeholder="Family" onChange={(e) => change({ fallbacks: { ...draft.fallbacks, [c]: e.target.value } })} />
          </label>
        ))}
        {draft.attachment ? (
          <div className="file"><span><b>{draft.attachment.filename}</b><small>{size(draft.attachment.size)}</small></span><button className="quiet" onClick={() => change({ attachment: null })}>Remove</button></div>
        ) : (
          <label className="drop small"><input type="file" accept="image/jpeg,image/png,video/mp4,application/pdf" onChange={(e) => { void attach(e.target.files?.[0]); e.target.value = ''; }} />
            <b>Add an image, video or PDF</b><span className="muted">JPG, PNG or MP4 up to 16 MB, PDF up to 50 MB</span></label>
        )}
        {act.error && <Note tone="bad">{act.error}</Note>}
      </div>
      <aside>
        <p className="muted">Preview{sample?.name ? ` for ${sample.name}` : ''}</p>
        <Bubble text={sample ? render(draft.text, sample.data, draft.fallbacks).trim() : draft.text} attachment={draft.attachment} />
        <div className="row end"><span className="muted">{saved ? 'Saved' : 'Saving'}</span>
          <button className="primary" onClick={async () => { await flush(); go(`/list/${sheet.id}/send`); }}>Review</button></div>
      </aside>
    </div>
  );
}

// ── Review and send ─────────────────────────────────────────────────────────
function Review({ sheet, ready, active }: { sheet: Sheet; ready: boolean; active?: SendSummary }) {
  const { data: plan, error, reload } = useLive<Plan>(`/sheets/${sheet.id}/plan`, 'sheets');
  const [at, setAt] = useState(0);
  const [asking, setAsking] = useState(false);
  const [tested, setTested] = useState<string | null>(null);
  const test = useAction();
  const start = useAction();
  if (!plan) return error ? <Note tone="bad">{error}</Note> : <p className="muted">Loading</p>;

  const n = plan.recipients.length;
  const index = Math.min(at, Math.max(0, n - 1));
  const r = plan.recipients[index];
  const mins = (s: number) => Math.max(1, Math.round((n * s) / 60));

  return (
    <div className="split">
      <div className="stack">
        <section className="card big"><b>{n}</b><span>{n === 1 ? 'person gets' : 'people get'} this message</span>
          {n > 1 && <small className="muted">Takes about {mins(8)} to {mins(12)} minutes, one message every 6 to 10 seconds.</small>}</section>
        {plan.problems.map((p) => <Note key={p} tone="warn">{p}</Note>)}
        {plan.blanks.filter((b) => b.fallback).map((b) => <Note key={b.column}>{plural(b.people.length, 'person has', 'people have')} no {b.column}. Their message says "{b.fallback}" instead.</Note>)}
        {plan.duplicates.length > 0 && (
          <details className="card"><summary>{plural(plan.duplicates.length, 'shared number')}, messaged once each</summary>
            <ul>{plan.duplicates.map((d) => <li key={d.number}><span className="num">{d.number}</span>: sent to {d.kept}, not repeated for {d.dropped.join(', ')}</li>)}</ul></details>
        )}
        {!ready && <Note tone="warn"><a href="#/connect">Connect WhatsApp</a> before sending.</Note>}
        {active && <Note tone="warn">Another send is in progress. Finish or stop it first.</Note>}
        <div className="row wrap">
          <button disabled={!ready || !r || active?.status === 'running' || test.busy} onClick={() => { setTested(null); void test.run(async () => {
            const o = await api<{ status: string; error: string | null }>('POST', `/sheets/${sheet.id}/test`);
            if (o.status !== 'sent') throw new Error(`The test didn't go through: ${o.error}`);
            setTested('Test sent. Check "Message yourself" in WhatsApp.');
          }); }}>{test.busy ? 'Sending test' : 'Send test to myself'}</button>
          <button className="primary" disabled={!ready || !!active || plan.problems.length > 0} onClick={() => setAsking(true)}>Send to {plural(n, 'person', 'people')}</button>
        </div>
        {tested && <Note tone="good">{tested}</Note>}
        {test.error && <Note tone="bad">{test.error}</Note>}
      </div>
      <aside>
        <div className="row pager">
          <button aria-label="Previous person" disabled={index === 0} onClick={() => setAt(index - 1)}>‹</button>
          <span>{r ? <><b>{r.name || 'No name'}</b><small className="num">{r.number}</small></> : 'Nobody selected'}</span>
          <button aria-label="Next person" disabled={index >= n - 1} onClick={() => setAt(index + 1)}>›</button>
        </div>
        <Bubble text={r?.text ?? sheet.draft.text} attachment={sheet.draft.attachment} />
      </aside>
      {asking && (
        <Confirm title={`Send to ${plural(n, 'person', 'people')}?`} action="Send now" busy={start.busy} error={start.error} onClose={() => { setAsking(false); void reload(); }}
          onConfirm={() => start.run(async () => go(`/sends/${(await api<{ id: number }>('POST', `/sheets/${sheet.id}/send`, { expected: n })).id}`))}>
          <p>Messages start going out right away. You can pause or stop, but messages already sent can't be taken back from here.</p>
          <p>Keep the Mac's lid open and the Terminal window running until it finishes.</p>
        </Confirm>
      )}
    </div>
  );
}
