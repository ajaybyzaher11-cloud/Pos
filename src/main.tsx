import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import {initAppUpdater} from './utils/appUpdater.ts';

initAppUpdater();

createRoot(document.getElementById('root')!).render(<App />);
