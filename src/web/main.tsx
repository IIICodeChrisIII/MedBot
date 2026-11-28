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
import { applySavedTheme, toggleTheme } from './theme';
import { applyDebugFromUrl, debugWordMatcher, toggleDebug } from './debug';
import { Picker } from './pages/Picker';
import { Interview } from './pages/Interview';
import { Board } from './pages/Board';
import { Report } from './pages/Report';
import { Proof } from './pages/Proof';
import { Sessions } from './pages/Sessions';
import { Replay } from './pages/Replay';
import { Create } from './pages/Create';
import { Learn } from './pages/Learn';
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

  // Demo controls: F8 board window, F9 reset everything, F10 toggle theme; typing "debug" toggles debug mode.
  useEffect(() => {
    const debugWord = debugWordMatcher();
    const on = async (e: KeyboardEvent) => {
      if (debugWord(e)) {
        const now = toggleDebug();
        setToast(now ? 'Debug mode on.' : 'Debug mode off.');
        setTimeout(() => setToast(null), 1600);
      } else if (e.key === 'F8') {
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
        toggleTheme();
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
    case 'learn':
      el = <Learn />;
      break;
    default:
      el = <Picker />;
  }
  if (locked === null) return null;
  if (locked) return <Login />;
  // Phones: a bottom bar with the main places (not during an interview, where the composer lives at the bottom).
  const nav = !['interview', 'board', 'replay', 'room'].includes(page ?? '');
  return (
    <div className={nav ? 'withnav' : ''}>
      {el}
      {nav ? <MobileNav page={page ?? ''} /> : null}
      {toast ? <div className="toast">{toast}</div> : null}
    </div>
  );
}

function MobileNav({ page }: { page: string }) {
  const items: [string, string, string][] = [
    ['', 'Patients', 'M4 20v-1a6 6 0 0 1 12 0v1M10 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z'],
    ['learn', 'Learn', 'M3 7l9-4 9 4-9 4-9-4Zm3 2.5V15c0 1.7 2.7 3 6 3s6-1.3 6-3V9.5'],
    ['together', 'Partner', 'M2 20v-1a5 5 0 0 1 10 0v1M7 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Zm8 9v-1a5 5 0 0 1 7-4.6M17 11a3.5 3.5 0 1 0 0-7'],
    ['sessions', 'History', 'M12 7v5l3 2M21 12a9 9 0 1 1-9-9 9 9 0 0 1 9 9Z'],
    ['proof', 'Proof', 'M4 19V9m6 10V5m6 14v-7m4 7H2'],
  ];
  return (
    <nav className="mnav" aria-label="Main">
      {items.map(([to, label, d]) => (
        <a key={to} href={`#/${to}`} aria-current={page === to || (to === '' && page === '') ? 'page' : undefined}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d={d} />
          </svg>
          {label}
        </a>
      ))}
    </nav>
  );
}

// Installable app: keep the browser's install prompt for the "Install app" button.
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  (window as unknown as { __installPrompt?: Event }).__installPrompt = e;
  window.dispatchEvent(new Event('medbot-installable'));
});
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => undefined));
}

applySavedTheme();
applyDebugFromUrl();

// No StrictMode: its double effects would open two realtime voice connections in development.
// Reuse the root when the dev server hot-reloads this file: a second root would mount a second interview with
// its own voice connection (two voices, every caption twice).
const w = window as unknown as { __medbotRoot?: ReturnType<typeof createRoot> };
w.__medbotRoot ??= createRoot(document.getElementById('root')!);
w.__medbotRoot.render(<App />);
