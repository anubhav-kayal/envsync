import {Shell} from './components/Shell';
import {ToastProvider} from './components/Toast';
import {hrefFor, navigate, useRoute} from './router';

/**
 * The new dashboard, built beside the current one and served under /app/ until the switch-over. The routes arrive
 * screen by screen; until then it shows the frame, so the building blocks can be seen in a real browser.
 */
export function App() {
  const {segments} = useRoute();
  return (
    <ToastProvider>
      <Shell crumbs={[{label: 'Dashboard'}]} onFind={query => navigate(hrefFor('find') + '?q=' + encodeURIComponent(query))} findHref={hrefFor('find')}>
        <div className="head"><div><h1>EnvSync</h1><p>The new dashboard is being built. Current address: {'/' + segments.join('/')}</p></div></div>
      </Shell>
    </ToastProvider>
  );
}
