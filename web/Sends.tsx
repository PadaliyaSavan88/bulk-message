import { useState } from 'react';
import type { ResultStatus, Send, SendRecipient, SendSummary } from '../shared/types.ts';
import { api, plural, useAction, useLive, when } from './lib.ts';
import { Bubble, Confirm, Note } from './ui.tsx';

const RESULT: Record<ResultStatus, string> = { pending: 'Waiting', sending: 'Sending', sent: 'Sent', failed: 'Failed', unclear: 'Unclear', not_sent: 'Not sent' };
const STATE = { running: 'Sending', paused: 'Paused', stopped: 'Stopped', completed: 'Finished' };
const total = (s: SendSummary) => Object.values(s.counts).reduce((a, b) => a + b, 0);

export function Sends({ sends }: { sends: SendSummary[] | null }) {
  return (
    <>
      <h1>Sends</h1>
      {sends?.length === 0 && <p className="muted">Nothing sent yet. Choose a <a href="#/">list</a> and write a message to start.</p>}
      {sends && sends.length > 0 && (
        <ul className="list">{sends.map((s) => (
          <li key={s.id}><a href={`#/sends/${s.id}`}>
            <span><b>{s.sheetName}</b><small>{when(s.createdAt)}. {s.text.trim().split('\n')[0].slice(0, 70) || s.attachment?.filename}</small></span>
            <span className="num">{STATE[s.status]}, {s.counts.sent} of {total(s)} sent</span>
          </a></li>))}</ul>
      )}
    </>
  );
}

export function SendPage({ id, ready }: { id: number; ready: boolean }) {
  const { data: send, error } = useLive<Send>(`/sends/${id}`, 'sends');
  const [filter, setFilter] = useState<ResultStatus | 'all'>('all');
  const [asking, setAsking] = useState<'stop' | SendRecipient | null>(null);
  const act = useAction();
  if (!send) return error ? <Note tone="bad">{error} <a href="#/sends">Back to sends</a></Note> : <p className="muted">Loading</p>;

  const { counts } = send;
  const all = total(send);
  const left = counts.pending + counts.sending;
  const post = (path: string, body?: unknown) => act.run(() => api('POST', `/sends/${id}${path}`, body));
  const active = send.status === 'running' || send.status === 'paused';
  const shown = send.recipients.filter((r) => filter === 'all' || r.status === filter);

  return (
    <>
      <header className="title"><div><h1>{send.sheetName}</h1><p className="muted">Started {when(send.createdAt)}</p></div></header>
      <div className="split">
        <div className="stack">
          <section className="card stack">
            <div className="progress"><span><b>{STATE[send.status]}</b><span className="num">{all - left - counts.not_sent} of {all} done</span></span><progress value={all - left - counts.not_sent} max={all} /></div>
            {send.status === 'paused' && send.pauseReason && <Note tone="warn">{send.pauseReason}</Note>}
            <div className="row wrap">
              {send.status === 'running' && <button onClick={() => post('/pause')}>Pause</button>}
              {send.status === 'paused' && <button className="primary" disabled={!ready || act.busy} onClick={() => post('/resume')}>Resume</button>}
              {active && <button onClick={() => setAsking('stop')}>Stop</button>}
              {!active && counts.failed > 0 && <button className="primary" disabled={!ready || act.busy} onClick={() => post('/retry', { from: 'failed' })}>Retry {counts.failed} failed</button>}
              {!active && counts.not_sent > 0 && <button disabled={!ready || act.busy} onClick={() => post('/retry', { from: 'not_sent' })}>Send to the {counts.not_sent} not sent</button>}
            </div>
            {act.error && <Note tone="bad">{act.error}</Note>}
          </section>
          {counts.unclear > 0 && <Note tone="warn">{plural(counts.unclear, 'message is', 'messages are')} unclear. Open the chat on your phone to see whether it arrived, then choose below.</Note>}
          <div className="filters" role="group" aria-label="Filter by result">
            {(['all', 'sent', 'failed', 'unclear', 'sending', 'pending', 'not_sent'] as const).filter((k) => k === 'all' || counts[k] > 0).map((k) => (
              <button key={k} aria-pressed={filter === k} onClick={() => setFilter(k)}>{k === 'all' ? 'Everyone' : RESULT[k]} <b>{k === 'all' ? all : counts[k]}</b></button>))}
          </div>
          <div className="scroll tall"><table>
            <thead><tr><th>Name</th><th>Number</th><th>Result</th></tr></thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.id}>
                  <td>{r.name || <span className="muted">No name</span>}</td><td className="num">{r.number}</td>
                  <td><span className={`status ${r.status}`}>{RESULT[r.status]}</span>
                    {r.error && <small>{r.error}</small>}
                    {r.status === 'unclear' && <div className="row"><button className="link" disabled={act.busy} onClick={() => post(`/recipients/${r.id}/resolve`, { action: 'sent' })}>It arrived</button>
                      <button className="link" disabled={!ready || act.busy} onClick={() => setAsking(r)}>Send again</button></div>}
                  </td>
                </tr>))}
              {shown.length === 0 && <tr><td colSpan={3} className="muted center">Nobody here.</td></tr>}
            </tbody>
          </table></div>
        </div>
        <aside><p className="muted">Message</p><Bubble text={send.recipients[0]?.text ?? send.text} attachment={send.attachment} /></aside>
      </div>
      {asking === 'stop' && (
        <Confirm title="Stop this send?" action="Stop sending" danger busy={act.busy} error={act.error} onClose={() => setAsking(null)} onConfirm={async () => { if (await post('/stop')) setAsking(null); }}>
          <p>{plural(left, 'person', 'people')} won't get the message. You can still send to them later from this page.</p>
        </Confirm>)}
      {asking && asking !== 'stop' && (
        <Confirm title={`Send again to ${asking.name || asking.number}?`} action="Send again" busy={act.busy} error={act.error} onClose={() => setAsking(null)}
          onConfirm={async () => { if (await post(`/recipients/${asking.id}/resolve`, { action: 'again' })) setAsking(null); }}>
          <p>If the first message did arrive, they'll get it twice. Check the chat on your phone first.</p>
        </Confirm>)}
    </>
  );
}
