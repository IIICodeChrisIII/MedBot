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
import { api, go, openBoardWindow, useHashRoute } from './api';
import { Picker } from './pages/Picker';
import { Interview } from './pages/Interview';
import { Board } from './pages/Board';
import { Report } from './pages/Report';
import { Proof } from './pages/Proof';
import { Sessions } from './pages/Sessions';
import { Replay } from './pages/Replay';
import { Create } from './pages/Create';

function App() {
  const route = useHashRoute();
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
        if (!window.location.hash.startsWith('#/board')) go('');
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
    case 'replay':
      el = <Replay key={id} sessionId={id!} />;
      break;
    default:
      el = <Picker />;
  }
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
createRoot(document.getElementById('root')!).render(<App />);
