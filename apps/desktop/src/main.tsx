import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import {applyUiTheme, loadPrefs} from './prefs';
import {initXqWasm} from './wasm/xqCoreWasm';

applyUiTheme(loadPrefs().uiTheme);

void initXqWasm();

createRoot(document.getElementById('root')!).render(<App />);
