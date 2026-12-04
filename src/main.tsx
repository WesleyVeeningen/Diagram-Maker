import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';

// Mount the app on the root element from index.html
const rootElement = document.getElementById('root');
if (!rootElement) {
    throw new Error('Root element #root not found in index.html');
}

createRoot(rootElement).render(
    <StrictMode>
        <App />
    </StrictMode>,
);
