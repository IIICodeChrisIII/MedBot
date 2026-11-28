import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/bricolage-grotesque/600.css';
import '@fontsource/bricolage-grotesque/800.css';
import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/400-italic.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/600.css';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import '@fontsource/ibm-plex-mono/600.css';
import './styles.css';
import { api, go, openBoardWindow, useHashRoute, type Config } from './api';
import { TopBar } from './components';
import { Picker } from './pages/Picker';
import { Interview } from './pages/Interview';
import { Board } from './pages/Board';
import { Report } from './pages/Report';
import { Proof } from './pages/Proof';
import { Sessions } from './pages/Sessions';
import { Replay } from './pages/Replay';
import { Create } from './pages/Create';
import { Lobby } from './pages/Lobby';
import { Roleplay } from './pages/Roleplay';

/** Shown on the hosted version until the browser has entered the team's access code. */
function Login() {
  const [code, setCode] = useState('');
  const [err, setErr] = useState<string | null>(null);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const r = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) });
    if (r.ok) window.location.reload();
    else setErr('That code is not right.');
  }
  return (
    <div className="page">
      <TopBar left={<span>Virtual interview patient</span>} />
      <main className="picker" style={{ maxWidth: 560 }}>
        <p className="kicker">Team access</p>
        <h1>Enter the access code</h1>
        <p className="lead">Ask the team for the code. You only need it once per browser.</p>
        <form onSubmit={submit} style={{ display: 'flex', gap: 10 }}>
          <input
            type="password"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            autoFocus
            aria-label="Access code"
            style={{ flex: 1, padding: '14px 16px', fontSize: 19, borderRadius: 8, border: '1.5px solid var(--line-strong)', background: 'var(--card)' }}
          />
          <button className="btn primary" type="submit" disabled={!code}>
            Enter
          </button>
        </form>
        {err ? <div className="notice err">{err}</div> : null}
      </main>
    </div>
  );
}

function App() {
  const route = useHashRoute();
  const [locked, setLocked] = useState<boolean | null>(null);
  useEffect(() => {
    fetch('/api/config')
      .then((r) => r.json())
      .then((c: Config) => setLocked(!!c.locked))
      .catch(() => setLocked(false));
  }, []);
  const [toast, setToast] = useState<string | null>(null);

  // Demo controls: F8 board window, F9 reset everything, F10 toggle theme.
  useEffect(() => {
    const on = async (e: KeyboardEvent) => {
      if (e.key === 'F8') {
        e.preventDefault();
        openBoardWindow();
      } else if (e.key === 'F9') {
        e.preventDefault();
        await api.reset().catch(() => undefined);
        setToast('Reset. Ready for the next interview.');
        setTimeout(() => setToast(null), 2000);
        if (!/^#\/(board|room|together)/.test(window.location.hash)) go('');
      } else if (e.key === 'F10') {
        e.preventDefault();
        const root = document.documentElement;
        const dark = root.dataset.theme === 'dark' || (!root.dataset.theme && matchMedia('(prefers-color-scheme: dark)').matches);
        root.dataset.theme = dark ? 'light' : 'dark';
        localStorage.setItem('frank.theme', root.dataset.theme);
      }
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, []);

  const [page, id] = route;
  let el;
  switch (page) {
    case 'interview':
      el = <Interview key={id} sessionId={id!} />;
      break;
    case 'board':
      el = <Board key={id ?? 'active'} sessionId={id ?? 'active'} />;
      break;
    case 'report':
      el = <Report key={id} sessionId={id!} />;
      break;
    case 'proof':
      el = <Proof />;
      break;
    case 'sessions':
      el = <Sessions />;
      break;
    case 'create':
      el = <Create />;
      break;
    case 'together':
      el = <Lobby />;
      break;
    case 'room':
      el = <Roleplay key={id} roomId={id!} />;
      break;
    case 'replay':
      el = <Replay key={id} sessionId={id!} />;
      break;
    default:
      el = <Picker />;
  }
  if (locked === null) return null;
  if (locked) return <Login />;
  return (
    <>
      {el}
      {toast ? <div className="toast">{toast}</div> : null}
    </>
  );
}

const saved = localStorage.getItem('frank.theme');
if (saved === 'light' || saved === 'dark') document.documentElement.dataset.theme = saved;

// No StrictMode: its double effects would open two realtime voice connections in development.
// Reuse the root when the dev server hot-reloads this file: a second root would mount a second interview with
// its own voice connection (two voices, every caption twice).
const w = window as unknown as { __medbotRoot?: ReturnType<typeof createRoot> };
w.__medbotRoot ??= createRoot(document.getElementById('root')!);
w.__medbotRoot.render(<App />);
