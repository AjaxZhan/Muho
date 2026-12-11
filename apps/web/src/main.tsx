import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App';

if (
  typeof window !== 'undefined' &&
  '__TAURI_INTERNALS__' in window &&
  typeof navigator !== 'undefined' &&
  /Mac/i.test(navigator.platform || navigator.userAgent)
) {
  document.documentElement.classList.add('muho-macos-overlay');
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
