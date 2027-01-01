import { createRoot } from 'react-dom/client';
import type { Connection, SendSummary } from '../shared/types.ts';
import { useAppOnline, useHash, useLive } from './lib.ts';
import { Connect } from './Connect.tsx';
import { Lists } from './Lists.tsx';
import { SheetPage } from './SheetPage.tsx';
import { SendPage, Sends } from './Sends.tsx';
import { Note } from './ui.tsx';
import './style.css';

const STATE: Record<Connection['state'], [string, string]> = {
  starting: ['Starting WhatsApp', 'wait'], qr: ['Not connected', 'bad'], linking: ['Linking', 'wait'],
  ready: ['Connected', 'good'], offline: ['No connection', 'bad'], error: ['Needs attention', 'bad'],
};

function App() {
  const [, section, id, tab] = useHash().split('/');
  const online = useAppOnline();
  const { data: connection } = useLive<Connection>('/connection', 'connection');
  const { data: sends } = useLive<SendSummary[]>('/sends', 'sends');
  const active = sends?.find((s) => s.status === 'running' || s.status === 'paused');
  const [label, tone] = connection ? STATE[connection.state] : ['Loading', 'wait'];
  const ready = connection?.state === 'ready';

  return (
    <div className="shell">
      <nav>
        <a className="brand" href="#/">Bulk Message</a>
        <a href="#/" aria-current={!section || section === 'list' ? 'page' : undefined}>Lists</a>
        <a href="#/sends" aria-current={section === 'sends' ? 'page' : undefined}>Sends</a>
        <a className="account" href="#/connect" aria-current={section === 'connect' ? 'page' : undefined}>
          <span><i className={`dot ${tone}`} />{label}</span>
          <small>{connection?.account ? `${connection.account.name} ${connection.account.number}` : 'Open to connect WhatsApp'}</small>
        </a>
      </nav>
      <main>
        {!online && <Note tone="bad">The app has stopped. Start it again from Terminal and this page will reconnect.</Note>}
        {connection?.demo && <Note tone="warn">Demo mode. Nothing is sent to WhatsApp.</Note>}
        {active && !(section === 'sends' && Number(id) === active.id) && (
          <a className="activebar" href={`#/sends/${active.id}`}>
            <b>{active.status === 'running' ? 'Sending' : 'Send paused'}: {active.sheetName}</b>
            <span>{active.counts.sent} sent, {active.counts.pending + active.counts.sending} left</span>
          </a>
        )}
        {section === 'connect' ? <Connect connection={connection} sending={active?.status === 'running'} />
          : section === 'list' && id ? <SheetPage key={id} id={Number(id)} tab={tab ?? 'people'} ready={ready} active={active} />
          : section === 'sends' ? (id ? <SendPage key={id} id={Number(id)} ready={ready} /> : <Sends sends={sends} />)
          : <Lists ready={ready} />}
      </main>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
