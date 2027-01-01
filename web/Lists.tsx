import { useState, type DragEvent } from 'react';
import type { ParsedUpload, SheetSummary } from '../shared/types.ts';
import { api, go, plural, useAction, useLive, when } from './lib.ts';
import { Dialog, Note } from './ui.tsx';

export function Lists({ ready }: { ready: boolean }) {
  const { data: sheets, error } = useLive<SheetSummary[]>('/sheets', 'sheets');
  const [upload, setUpload] = useState<{ file: File; parsed: ParsedUpload } | null>(null);
  const [over, setOver] = useState(false);
  const act = useAction();

  const choose = (file: File | undefined) => file && act.run(async () => setUpload({ file, parsed: await parse(file) }));
  const drop = (e: DragEvent) => { e.preventDefault(); setOver(false); void choose(e.dataTransfer.files[0]); };

  return (
    <>
      <h1>Lists</h1>
      {!ready && <Note tone="warn"><a href="#/connect">Connect WhatsApp</a> to check numbers and send messages. You can upload a list now.</Note>}
      <label className={`drop ${over ? 'over' : ''}`} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={drop}>
        <input type="file" accept=".xlsx,.xls,.csv" onChange={(e) => { void choose(e.target.files?.[0]); e.target.value = ''; }} />
        <b>{act.busy ? 'Reading the file' : 'Upload a list of family members'}</b>
        <span className="muted">Choose or drop an Excel or CSV file with names and mobile numbers.</span>
      </label>
      {(act.error || error) && <Note tone="bad">{act.error ?? error}</Note>}
      {sheets && sheets.length > 0 && (
        <ul className="list">
          {sheets.map((s) => (
            <li key={s.id}><a href={`#/list/${s.id}`}>
              <span><b>{s.name}</b><small>Added {when(s.createdAt)}</small></span>
              <span className="num">{s.on} of {plural(s.total, 'person', 'people')} on WhatsApp</span>
            </a></li>
          ))}
        </ul>
      )}
      {upload && <ChooseColumns {...upload} onClose={() => setUpload(null)} />}
    </>
  );
}

function parse(file: File, worksheet = '') {
  const form = new FormData();
  form.append('worksheet', worksheet);
  form.append('file', file);
  return api<ParsedUpload>('POST', '/sheets/parse', form);
}

function ChooseColumns({ file, parsed, onClose }: { file: File; parsed: ParsedUpload; onClose: () => void }) {
  const [p, setP] = useState(parsed);
  const [name, setName] = useState(file.name.replace(/\.[^.]+$/, ''));
  const [nameCol, setNameCol] = useState(p.guess.nameCol ?? '');
  const [phoneCol, setPhoneCol] = useState(p.guess.phoneCol ?? '');
  const act = useAction();

  const pickWorksheet = (w: string) => act.run(async () => {
    const next = await parse(file, w);
    setP(next); setNameCol(next.guess.nameCol ?? ''); setPhoneCol(next.guess.phoneCol ?? '');
  });
  const save = () => act.run(async () => {
    const form = new FormData();
    Object.entries({ name, nameCol, phoneCol, worksheet: p.worksheet }).forEach(([k, v]) => form.append(k, v));
    form.append('file', file);
    const { id } = await api<{ id: number }>('POST', '/sheets', form);
    go(`/list/${id}`);
  });

  return (
    <Dialog title="Set up this list" onClose={onClose}>
      <div className="stack">
        <label className="field">List name<input value={name} maxLength={100} onChange={(e) => setName(e.target.value)} /></label>
        {p.worksheets.length > 1 && <label className="field">Excel tab<select value={p.worksheet} onChange={(e) => pickWorksheet(e.target.value)}>{p.worksheets.map((w) => <option key={w}>{w}</option>)}</select></label>}
        <div className="two">
          <label className="field">Mobile numbers are in<select value={phoneCol} onChange={(e) => setPhoneCol(e.target.value)}><option value="">Choose a column</option>{p.columns.map((c) => <option key={c}>{c}</option>)}</select></label>
          <label className="field">Names are in<select value={nameCol} onChange={(e) => setNameCol(e.target.value)}><option value="">No name column</option>{p.columns.filter((c) => c !== phoneCol).map((c) => <option key={c}>{c}</option>)}</select></label>
        </div>
        <div className="scroll"><table>
          <thead><tr>{p.columns.map((c) => <th key={c} className={c === phoneCol || c === nameCol ? 'picked' : ''}>{c}</th>)}</tr></thead>
          <tbody>{p.sample.map((r, i) => <tr key={i}>{r.map((v, j) => <td key={j}>{v}</td>)}</tr>)}</tbody>
        </table></div>
        <p className="muted">{plural(p.rowCount, 'person', 'people')} in this file. Numbers without a country code are treated as Indian (+91).</p>
        {act.error && <Note tone="bad">{act.error}</Note>}
      </div>
      <div className="row end"><button onClick={onClose}>Cancel</button><button className="primary" disabled={act.busy || !phoneCol} onClick={save}>Save list</button></div>
    </Dialog>
  );
}
