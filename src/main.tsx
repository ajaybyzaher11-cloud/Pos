import {createRoot} from 'react-dom/client';
import {registerSW} from 'virtual:pwa-register';
import App from './App.tsx';
import './index.css';

let hadInitialController =
  typeof navigator !== 'undefined' && 'serviceWorker' in navigator && Boolean(navigator.serviceWorker.controller);
let refreshingOnUpdate = false;

if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadInitialController) {
      hadInitialController = true;
      return;
    }
    if (navigator.onLine === false) {
      return;
    }
    if (refreshingOnUpdate) return;
    refreshingOnUpdate = true;
    window.location.reload();
  });
}

const updateSW = registerSW({
  immediate: true,
  onNeedRefresh() {
    if (typeof navigator === 'undefined' || navigator.onLine !== false) {
      void updateSW(true);
    }
  },
  onRegisteredSW(_swUrl, registration) {
    if (!registration) return;
    if (typeof navigator === 'undefined' || navigator.onLine !== false) {
      void registration.update().catch(() => {});
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && navigator.onLine !== false) {
          void registration.update().catch(() => {});
        }
      });
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('online', () => {
        void registration.update().catch(() => {});
      });
    }
  },
});

createRoot(document.getElementById('root')!).render(<App />);
