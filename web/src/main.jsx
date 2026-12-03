import { render } from 'preact';
import { App } from './App.jsx';
import './styles.css';
import './chat.css';
import './lists.css';
import './calendar.css';

render(<App />, document.getElementById('app'));

// Service worker: offline app shell. Only registered in production builds, where the
// origin is secure or localhost, which browsers require.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js', { scope: './' }).catch((err) => {
    console.warn('Service worker registration failed', err);
  });
}
