import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import {initXqWasm} from './wasm/xqCoreWasm';

void initXqWasm();

createRoot(document.getElementById('root')!).render(<App />);
