import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { App } from './App';
import { useProjectStore } from './store/projectStore';

const rootEl = document.getElementById('root');
if (!rootEl) {
  throw new Error('Root element #root not found');
}

// Synchronously restore browser autosave snapshot before the first render
// so returning users land directly on their project with zero Sawhorse flash.
void useProjectStore.getState().hydrateFromAutosave();

createRoot(rootEl).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
