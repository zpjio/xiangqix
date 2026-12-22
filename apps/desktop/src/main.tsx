import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import {applyUiTheme, loadPrefs} from './prefs';
import {installDiagnosticsCapture} from './utils/diagnostics';
import {initXqWasm} from './wasm/xqCoreWasm';

installDiagnosticsCapture();
applyUiTheme(loadPrefs().uiTheme);

void initXqWasm();

createRoot(document.getElementById('root')!).render(<App />);
