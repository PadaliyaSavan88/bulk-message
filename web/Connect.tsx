import { useState } from 'react';
import type { Connection } from '../shared/types.ts';
import { api, useAction } from './lib.ts';
import { Confirm, Note } from './ui.tsx';

export function Connect({ connection: c, sending }: { connection: Connection | null; sending?: boolean }) {
  const [asking, setAsking] = useState<'disconnect' | 'reset' | null>(null);
  const act = useAction();
  if (!c) return <p className="muted">Loading</p>;
  return (
    <>
      <h1>WhatsApp connection</h1>
      {c.state === 'qr' && c.qr && (
        <section className="card qr">
          <img src={c.qr} alt="QR code to link WhatsApp" width="280" height="280" />
          <div>
            <h2>Scan with your phone</h2>
            <ol>
              <li>Open WhatsApp on your phone.</li>
              <li>Go to <b>Linked devices</b>, in Settings on iPhone or the menu on Android.</li>
              <li>Tap <b>Link a device</b> and point the camera at this code.</li>
            </ol>
            <p className="muted">The code refreshes by itself. You only need to do this once.</p>
          </div>
        </section>
      )}
      {(c.state === 'starting' || c.state === 'linking') && (
        <section className="card"><h2>{c.state === 'linking' ? 'Linking your account' : 'Opening WhatsApp'}</h2><p className="muted">This can take a minute or two. Keep this page open.</p>
          <p className="muted">Stuck here? <button className="link" onClick={() => setAsking('reset')}>Reset connection</button></p></section>
      )}
      {c.state === 'error' && (
        <section className="card stack">
          <h2>WhatsApp didn't open</h2>
          <Note tone="bad">{c.error}</Note>
          <p className="muted">Try again first. If it keeps failing, reset the connection and scan a new QR code.</p>
          <div className="row"><button className="primary" disabled={act.busy} onClick={() => act.run(() => api('POST', '/connection/retry'))}>Try again</button>
            <button onClick={() => setAsking('reset')}>Reset connection</button></div>
        </section>
      )}
      {(c.state === 'ready' || c.state === 'offline') && c.account && (
        <section className="card stack">
          <div><h2>{c.account.name}</h2><p className="num">{c.account.number}</p></div>
          {c.state === 'offline' ? <Note tone="warn">WhatsApp can't be reached. Check this Mac's internet. It reconnects by itself.</Note>
            : <p>Messages are sent from this account.</p>}
          <div><button disabled={sending} onClick={() => setAsking('disconnect')}>Disconnect</button></div>
          {sending && <p className="muted">Pause or stop the send before disconnecting.</p>}
        </section>
      )}
      <Note>This uses WhatsApp Web unofficially. WhatsApp can restrict or ban numbers that send many similar messages, so only message people who know you.</Note>
      {asking && (
        <Confirm title={asking === 'reset' ? 'Reset the connection?' : 'Disconnect WhatsApp?'} action={asking === 'reset' ? 'Reset' : 'Disconnect'} danger busy={act.busy} error={act.error} onClose={() => setAsking(null)}
          onConfirm={async () => { if (await act.run(() => api('POST', '/connection/reset'))) setAsking(null); }}>
          <p>You'll need to scan the QR code again to send messages. Your lists and history stay.</p>
        </Confirm>
      )}
    </>
  );
}
