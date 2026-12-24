import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { API_ROUTES } from '@agentport/core/api';
import './index.css';

export function App() {
  return (
    <main className="min-h-screen p-8 font-sans">
      <h1 className="text-2xl font-semibold">AgentPort Local Workbench</h1>
      <p className="mt-2 text-sm text-slate-400">
        API health endpoint: {API_ROUTES.health}
      </p>
    </main>
  );
}

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
