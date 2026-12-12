import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';
import './workbench.css';
import { installBrowserDefaultGuards } from './lib/browser-defaults';

const removeBrowserGuards = installBrowserDefaultGuards();
if (import.meta.hot) import.meta.hot.dispose(removeBrowserGuards);

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
