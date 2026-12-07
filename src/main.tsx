import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { SettingsWindow } from './components/SettingsWindow';
import { TrayBrightnessPopup } from './components/TrayBrightnessPopup';
import { ErrorBoundary } from './components/ErrorBoundary';
import './index.css';

const params = new URLSearchParams(window.location.search);
const isSettingsView = params.get('view') === 'settings' || window.location.hash.includes('settings');
const isTrayBrightnessView = params.get('view') === 'trayBrightness';

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <ErrorBoundary>
      {isTrayBrightnessView ? (
        <TrayBrightnessPopup />
      ) : isSettingsView ? (
        <SettingsWindow />
      ) : (
        <App />
      )}
    </ErrorBoundary>
  </React.StrictMode>
);
