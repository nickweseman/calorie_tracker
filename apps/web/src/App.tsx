import { type ComponentType, lazy, Suspense, useEffect } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { ErrorToast } from './components/ErrorToast.tsx';
import { UndoToast } from './components/UndoToast.tsx';
import { UpdatePrompt } from './components/UpdatePrompt.tsx';
import { TabBar } from './components/TabBar.tsx';
import { Button, Spinner } from './components/ui.tsx';
import { accessReauthUrl, ApiError } from './lib/api.ts';
import { useOfflineSnapshotState } from './lib/offlineSnapshot.ts';
import { useBottomInsets } from './lib/useBottomInsets.ts';
import { useMe, useWarmCache } from './lib/queries.ts';
import { Login } from './routes/Login.tsx';
import { Today } from './routes/Today.tsx';

/**
 * A deploy replaces every hashed chunk, so a tab that has been open across one
 * will ask for a file that no longer exists the moment you navigate. That
 * surfaces as a blank screen rather than an error, so treat a failed chunk
 * fetch as "the app moved underneath me" and reload once.
 *
 * The sessionStorage guard matters: without it, a genuinely missing chunk
 * would reload forever.
 */
const RELOAD_GUARD = 'eats:chunk-reloaded';

function lazyRoute<T extends ComponentType<unknown>>(
  load: () => Promise<{ default: T }>,
) {
  return lazy(() =>
    load().catch((error: unknown) => {
      if (!sessionStorage.getItem(RELOAD_GUARD)) {
        sessionStorage.setItem(RELOAD_GUARD, '1');
        window.location.reload();
      }
      throw error;
    }),
  );
}

// A load that succeeds means we are on a coherent build; forget the guard so a
// later deploy can reload again.
if (typeof sessionStorage !== 'undefined') {
  window.addEventListener('load', () => sessionStorage.removeItem(RELOAD_GUARD));
}

/**
 * Today is the screen the app opens on, so it ships in the main bundle.
 * The rest are split out: Trends pulls in Recharts and Add pulls in the
 * barcode detector's WebAssembly, neither of which should be downloaded
 * before they are needed on a phone connection.
 */
const loadAdd = () => import('./routes/Add.tsx');
const loadFoods = () => import('./routes/Foods.tsx');
const loadTrends = () => import('./routes/Trends.tsx');
const loadWeek = () => import('./routes/Week.tsx');
const loadDefaults = () => import('./routes/Defaults.tsx');
const loadFavorites = () => import('./routes/Favorites.tsx');
const loadCuration = () => import('./routes/Curation.tsx');

/**
 * Fetched once the first screen has settled, so the first tap on a tab shows
 * the tab rather than a spinner while its code arrives.
 */
function usePreloadedRoutes() {
  useEffect(() => {
    const connection = (navigator as { connection?: { saveData?: boolean } })
      .connection;
    if (connection?.saveData) return;
    const timer = setTimeout(() => {
      // Phase 13 WS10: preload Add only, not Trends/Recharts or Foods.
      loadAdd().catch(() => {});
    }, 1500);
    return () => clearTimeout(timer);
  }, []);
}

const Add = lazyRoute(() => loadAdd().then((m) => ({ default: m.Add })));
const Week = lazyRoute(() => loadWeek().then((m) => ({ default: m.Week })));
const Defaults = lazyRoute(() =>
  loadDefaults().then((m) => ({ default: m.Defaults })),
);
const Favorites = lazyRoute(() =>
  loadFavorites().then((m) => ({ default: m.Favorites })),
);
const Curation = lazyRoute(() =>
  loadCuration().then((m) => ({ default: m.Curation })),
);
const NewFood = lazyRoute(() =>
  import('./routes/NewFood.tsx').then((m) => ({ default: m.NewFood })),
);
const Trends = lazyRoute(() => loadTrends().then((m) => ({ default: m.Trends })));
const Foods = lazyRoute(() => loadFoods().then((m) => ({ default: m.Foods })));
const Settings = lazyRoute(() =>
  import('./routes/Settings.tsx').then((m) => ({ default: m.Settings })),
);

function OfflineSnapshotBar() {
  const offline = useOfflineSnapshotState();
  if (offline.isOnline && !offline.usingSnapshot) return null;
  return (
    <div className="bg-amber-500/12 border-amber-500/30 text-ink mb-3 rounded-xl border px-3 py-2 text-center text-[12px]">
      {!offline.isOnline
        ? 'Offline — viewing cached snapshot (read-only)'
        : 'Showing cached snapshot'}
    </div>
  );
}

function Shell() {
  useWarmCache(true);
  useBottomInsets();
  usePreloadedRoutes();
  const { pathname } = useLocation();
  const section = pathname.split('/')[1] === 'day' ? '' : pathname.split('/')[1];

  return (
    <>
      {/* Opaque backdrop behind the iOS status bar / Dynamic Island so scrolled
          content never bleeds behind the clock or battery icons. */}
      <div
        aria-hidden
        className="bg-surface pointer-events-none fixed inset-x-0 top-0 z-30"
        style={{ height: 'env(safe-area-inset-top, 0px)' }}
      />
      {/* Top padding clears the iOS status bar / Dynamic Island plus comfortable
          space below the Control Center pull zone; bottom padding clears the
          fixed tab bar plus the home indicator. Trends alone widens on a large
          screen: charts are the one thing here that is better for the room. */}
      <div
        className={`mx-auto max-w-lg px-4 pb-28 ${
          section === 'trends' ? 'lg:max-w-5xl' : ''
        }`}
        style={{ paddingTop: 'calc(1.25rem + env(safe-area-inset-top, 0px))' }}
      >
        <OfflineSnapshotBar />
        <ErrorBoundary>
          <Suspense fallback={<Spinner label="" />}>
            <Routes>
              <Route path="/" element={<Today />} />
              <Route path="/day/:date" element={<Today />} />
              <Route path="/week" element={<Week />} />
              <Route path="/week/:date" element={<Week />} />
              <Route path="/defaults" element={<Defaults />} />
              <Route path="/defaults/:slotId" element={<Defaults />} />
              <Route path="/favorites" element={<Favorites />} />
              <Route path="/curation" element={<Curation />} />
              <Route path="/add" element={<Add />} />
              <Route path="/foods/new" element={<NewFood />} />
              {/* Same form, populated. */}
              <Route path="/foods/:id/edit" element={<NewFood />} />
              <Route path="/trends" element={<Trends />} />
              <Route path="/foods" element={<Foods />} />
              {/* Weight is a card on Trends now; old links and installs land there. */}
              <Route path="/weight" element={<Navigate to="/trends" replace />} />
              <Route path="/settings" element={<Settings />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </Suspense>
        </ErrorBoundary>
      </div>
      <TabBar />
      <UndoToast />
      <ErrorToast />
      <UpdatePrompt />
    </>
  );
}

export function App() {
  const me = useMe();

  if (me.isPending) {
    return (
      <div className="grid min-h-dvh place-items-center">
        <Spinner label="" />
      </div>
    );
  }

  // Signed out is `null`; an error means we never found out. Showing the
  // login form for the second would invite you to type a password at a
  // server that cannot answer, and blame you when it fails.
  if (me.isError) {
    const needsAccessAuth = me.error instanceof ApiError && me.error.requiresAccessAuth;
    const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
    return (
      <div className="grid min-h-dvh place-items-center px-6">
        <div className="max-w-sm text-center">
          <h1 className="text-ink text-lg font-semibold">
            {needsAccessAuth
              ? 'Session expired'
              : isOffline
                ? "You're offline"
                : "Can't reach Body Tracker"}
          </h1>
          <p className="text-muted mt-1 mb-5 text-[13px]">
            {isOffline
              ? 'Reconnect to Wi-Fi or cellular and try again.'
              : me.error instanceof ApiError
                ? me.error.message
                : 'Something went wrong reaching the server.'}
          </p>
          {needsAccessAuth ? (
            <Button onClick={() => window.location.assign(accessReauthUrl())}>
              Sign in
            </Button>
          ) : (
            <Button onClick={() => void me.refetch()} disabled={me.isFetching}>
              {me.isFetching ? 'Trying…' : 'Try again'}
            </Button>
          )}
        </div>
      </div>
    );
  }

  return <BrowserRouter>{me.data ? <Shell /> : <Login />}</BrowserRouter>;
}
