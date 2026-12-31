import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';

// Make background transparent only for overlay / selector hash routes
const hash = window.location.hash;
if (
  hash.startsWith('#/overlay') ||
  hash.startsWith('#/roi') ||
  hash.startsWith('#/snip') ||
  hash.startsWith('#/composer')
) {
  document.documentElement.style.background = 'transparent';
  document.body.style.background = 'transparent';
} else {
  document.documentElement.style.background = '#0b0e14';
  document.body.style.background = '#0b0e14';
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
