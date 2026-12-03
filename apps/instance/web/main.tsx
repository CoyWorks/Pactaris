import {listenForSignOut} from './session-invalidation.js';
import {OperatorPage} from './operator.js';
import React, {useEffect, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {createTranslator, formatTime} from '../../../packages/i18n/index.js';
// Self-hosted fonts (SIL Open Font License), latin only: no request leaves the app's own origin.
import '@fontsource/inter/latin-400.css';
import '@fontsource/inter/latin-500.css';
import '@fontsource/inter/latin-600.css';
import '@fontsource/inter/latin-700.css';
import '@fontsource/space-grotesk/latin-600.css';
import '@fontsource/space-grotesk/latin-700.css';
import './style.css';
import {applyTheme, readTheme} from './appearance.js';
import {Portal} from './portal.js';
import type {DeploymentInfo} from '../../../packages/http/deployment-info.js';
type Status = {
  component: 'instance' | 'gateway';
  version: string;
  deployment?: DeploymentInfo | null;
  readiness: 'ready' | 'unavailable';
  locale: {language: string; format: string; timeZone: string};
  announcement?: {text: string; level: 'info' | 'warning'} | null;
};
applyTheme(readTheme());
function App() {
  const [status, setStatus] = useState<Status>(),
    [failed, setFailed] = useState(false),
    [checked, setChecked] = useState<Date>();
  useEffect(() => {
    let gone = false,
      gateway = false,
      timer: ReturnType<typeof setTimeout> | undefined,
      active: AbortController | undefined;
    const load = async () => {
      if (gone || document.hidden || !navigator.onLine || active) return;
      active = new AbortController();
      const timeout = setTimeout(() => active?.abort(), 10000);
      try {
        const res = await fetch('/api/status', {cache: 'no-store', signal: active.signal});
        if (!res.ok) throw Error('status');
        const data = (await res.json()) as Status;
        gateway = data.component === 'gateway';
        if (!gone) {
          setStatus(data);
          setFailed(false);
          setChecked(new Date());
        }
      } catch {
        if (!gone) setFailed(true);
      } finally {
        clearTimeout(timeout);
        active = undefined;
        if (!gone && !gateway)
          timer = setTimeout(() => {
            void load();
          }, 60000);
      }
    };
    const resume = () => {
      if (timer) clearTimeout(timer);
      if (document.hidden) {
        active?.abort();
      } else void load();
    };
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('online', resume);
    void load();
    return () => {
      gone = true;
      if (timer) clearTimeout(timer);
      active?.abort();
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('online', resume);
    };
  }, []);
  const translate = createTranslator(status?.locale.language);
  useEffect(() => {
    document.title = createTranslator(status?.locale.language)('app.title');
  }, [status?.locale.language]);
  const [offline, setOffline] = useState(!navigator.onLine);
  useEffect(() => {
    const update = () => setOffline(!navigator.onLine);
    const conceal = (event: PageTransitionEvent) => {
      if (event.persisted) document.getElementById('root')?.setAttribute('hidden', '');
    };
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) window.location.reload();
    };
    window.addEventListener('offline', update);
    window.addEventListener('online', update);
    window.addEventListener('pagehide', conceal);
    window.addEventListener('pageshow', restore);
    return () => {
      window.removeEventListener('offline', update);
      window.removeEventListener('online', update);
      window.removeEventListener('pagehide', conceal);
      window.removeEventListener('pageshow', restore);
    };
  }, []);
  useEffect(() => {
    if (status?.component === 'gateway' && 'serviceWorker' in navigator && window.isSecureContext) {
      void navigator.serviceWorker.register('/service-worker.js', {updateViaCache: 'none'}).catch(() => {});
    }
  }, [status?.component]);
  useEffect(() => {
    if (status?.component !== 'gateway') return;
    return listenForSignOut(() => {
      document.getElementById('root')?.setAttribute('hidden', '');
      window.location.reload();
    });
  }, [status?.component]);
  if (offline)
    return (
      <main>
        <h1>{translate('pwa.offlineTitle')}</h1>
        <p role="status">{translate('pwa.offlineDescription')}</p>
      </main>
    );
  if (!status)
    return (
      <main>
        <p role="status">{translate(failed ? 'foundation.offline' : 'workspace.loading')}</p>
      </main>
    );
  const page =
    status.component === 'gateway' ? (
      window.location.pathname === '/operator' ? (
        <OperatorPage {...status.locale} />
      ) : (
        <Portal {...status.locale} />
      )
    ) : (
      <main>
        <span className="eyebrow">{translate('app.title')}</span>
        <h1>{translate('foundation.title')}</h1>
        <p>{translate('app.description')}</p>
        <section aria-live="polite">
          <h2>{translate('foundation.status')}</h2>
          <p>
            {failed
              ? translate('foundation.offline')
              : !status
                ? translate('foundation.pending')
                : status.readiness === 'ready'
                  ? translate('foundation.ready')
                  : translate('foundation.unavailable')}
          </p>
          {status && (
            <dl>
              <dt>{translate('foundation.version')}</dt>
              <dd>{status.version}</dd>
              <dt>{translate('foundation.time')}</dt>
              <dd>{checked && formatTime(checked, status.locale.format, status.locale.timeZone)}</dd>
            </dl>
          )}
        </section>
        <p>{translate('foundation.description')}</p>
        <p className="notice">{translate('foundation.notEnabled')}</p>
      </main>
    );
  // A platform-wide notice set in the operator console, shown above every page.
  const banner =
    status?.announcement && window.location.pathname !== '/operator' ? (
      <div
        className={'announcement ' + status.announcement.level}
        role={status.announcement.level === 'warning' ? 'alert' : 'status'}
      >
        {status.announcement.text}
      </div>
    ) : null;
  return (
    <>
      {banner}
      {page}
      {status && (
        <footer className="release-footer">
          <small>
            {translate('foundation.version')} <code>{status.version}</code>
          </small>
          {status.deployment && (
            <>
              <small>
                {translate('deployment.commit')}{' '}
                <code title={status.deployment.revision}>{status.deployment.revision.slice(0, 12)}</code>
              </small>
              <small>
                {translate('deployment.appliedAt')}{' '}
                <time dateTime={status.deployment.appliedAt}>
                  {new Intl.DateTimeFormat(status.locale.format, {
                    dateStyle: 'medium',
                    timeStyle: 'long',
                    timeZone: status.locale.timeZone,
                  }).format(new Date(status.deployment.appliedAt))}
                </time>
              </small>
            </>
          )}
        </footer>
      )}
    </>
  );
}
createRoot(document.getElementById('root')!).render(<App />);
