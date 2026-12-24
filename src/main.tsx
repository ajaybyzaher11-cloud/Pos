import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import {initAppUpdater} from './utils/appUpdater.ts';
import {initPWAInstallListener} from './hooks/usePWAInstall.ts';

initPWAInstallListener();
initAppUpdater();

createRoot(document.getElementById('root')!).render(<App />);
