import { useEffect, useState } from 'react';
import { Workbox } from 'workbox-window';

let wb: Workbox | null = null;

/** Registers the service worker and offers to reload when a new version is ready. */
export function UpdatePrompt() {
  const [waiting, setWaiting] = useState(false);
  useEffect(() => {
    if (!('serviceWorker' in navigator) || import.meta.env.DEV) return;
    if (!wb) {
      wb = new Workbox('/sw.js');
      wb.addEventListener('waiting', () => setWaiting(true));
      wb.addEventListener('controlling', () => window.location.reload());
      void wb.register();
    }
  }, []);
  if (!waiting) return null;
  return (
    <div className="toasts" style={{ bottom: 'auto', top: 'calc(env(safe-area-inset-top) + 12px)' }}>
      <div className="toast" role="status">
        <span className="grow">A new version of Mise is ready.</span>
        <button className="btn" onClick={() => wb?.messageSkipWaiting()}>
          Reload
        </button>
      </div>
    </div>
  );
}
