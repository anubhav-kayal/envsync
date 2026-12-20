import {createRoot} from 'react-dom/client';
import './styles/app.css';

const root = document.getElementById('root');
if (root) createRoot(root).render(<main className="page"><h1>EnvSync</h1></main>);
