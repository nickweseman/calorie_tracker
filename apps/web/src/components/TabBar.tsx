import { useEffect, useRef, useState } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router';

function isTextInputElement(el: Element | null): boolean {
  if (!el) return false;
  if (el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return true;
  if (el.tagName !== 'INPUT') return false;
  const type = ((el as HTMLInputElement).type || 'text').toLowerCase();
  return !['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'range'].includes(type);
}

const TABS = [
  {
    to: '/',
    label: 'Today',
    icon: 'M3 11l9-8 9 8v9a2 2 0 0 1-2 2h-4v-6H9v6H5a2 2 0 0 1-2-2z',
  },
  { to: '/add', label: 'Add', icon: 'M12 5v14M5 12h14' },
  { to: '/trends', label: 'Trends', icon: 'M4 20V10M10 20V4M16 20v-7M22 20H2' },
  {
    to: '/foods',
    label: 'Foods',
    // A list: what the tab is, your foods one under the other.
    icon: 'M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01',
  },
  {
    to: '/settings',
    label: 'Settings',
    icon: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1A1.7 1.7 0 0 0 9 19.4a1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1A1.7 1.7 0 0 0 4.6 9a1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z',
  },
] as const;

export function TabBar() {
  const navigate = useNavigate();
  const { pathname, search, key } = useLocation();
  const ref = useRef<HTMLElement>(null);
  const focusedElRef = useRef<Element | null>(null);
  const [inputFocused, setInputFocused] = useState(false);

  // On iOS Safari/PWA, a fixed bottom-0 tab bar jumps to mid-screen above the
  // virtual keyboard whenever a form field is focused. Hide it while typing,
  // and ALWAYS re-sync when routes change, swipe-back happens, or the focused
  // input is unmounted (removing a focused element from the DOM does not fire
  // `focusout` in WebKit/iOS Safari).
  useEffect(() => {
    let blurTimer: number | undefined;
    const syncFocus = () => {
      const active = document.activeElement;
      const focused =
        active !== null &&
        active !== document.body &&
        active.isConnected &&
        isTextInputElement(active);
      if (!focused) focusedElRef.current = null;
      setInputFocused(focused);
    };
    const onFocusIn = (e: FocusEvent) => {
      if (blurTimer !== undefined) window.clearTimeout(blurTimer);
      const target = e.target as Element | null;
      if (isTextInputElement(target)) {
        focusedElRef.current = target;
        setInputFocused(true);
      }
    };
    const onFocusOut = () => {
      blurTimer = window.setTimeout(syncFocus, 60);
    };
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);
    window.addEventListener('popstate', syncFocus);
    window.addEventListener('pageshow', syncFocus);
    window.addEventListener('blur', syncFocus);
    document.addEventListener('visibilitychange', syncFocus);
    return () => {
      if (blurTimer !== undefined) window.clearTimeout(blurTimer);
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', onFocusOut);
      window.removeEventListener('popstate', syncFocus);
      window.removeEventListener('pageshow', syncFocus);
      window.removeEventListener('blur', syncFocus);
      document.removeEventListener('visibilitychange', syncFocus);
    };
  }, []);

  // Re-evaluate focus on every route transition (including iOS swipe-back from
  // Add, food detail, or Settings sub-screens) so an unmounted autofocused input
  // never leaves the tab bar hidden.
  useEffect(() => {
    const check = () => {
      const active = document.activeElement;
      const focused =
        active !== null &&
        active !== document.body &&
        active.isConnected &&
        isTextInputElement(active);
      if (!focused) focusedElRef.current = null;
      setInputFocused(focused);
    };
    check();
    const raf = window.requestAnimationFrame(check);
    const timer = window.setTimeout(check, 120);
    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(timer);
    };
  }, [pathname, search, key]);

  // Safety net while hidden: if the focused input is unmounted on the same route
  // (e.g. closing QuantitySheet, EntrySheet, or a modal without firing focusout),
  // restore the tab bar immediately. Costs zero CPU when no input is focused.
  useEffect(() => {
    if (!inputFocused) return;
    const id = window.setInterval(() => {
      const el = focusedElRef.current;
      const active = document.activeElement;
      if (
        !active ||
        active === document.body ||
        !active.isConnected ||
        !isTextInputElement(active) ||
        (el && !el.isConnected)
      ) {
        focusedElRef.current = null;
        setInputFocused(false);
      }
    }, 200);
    return () => window.clearInterval(id);
  }, [inputFocused]);

  // Published rather than assumed: the bar above this one needs to clear it,
  // and its real height depends on the border, the safe-area inset and
  // whatever the system font size does to the labels.
  //
  // Exact, not rounded: on a phone the height is fractional (56.7px at a
  // 2.75 pixel ratio), and rounding it up lifted the bar above by a fraction
  // of a pixel -- a hairline of page showing between the two bars. And the
  // border box is observed, not the default content box, because the
  // safe-area inset is padding: rotating the phone changes it without
  // changing the content, and the observer would never have fired.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const publish = () =>
      document.documentElement.style.setProperty(
        '--tabbar-h',
        `${el.getBoundingClientRect().height}px`,
      );
    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(el, { box: 'border-box' });
    return () => observer.disconnect();
  }, []);

  // Which tab the indicator sits under. Worked out here rather than read off
  // NavLink, because the indicator is one element that slides between tabs
  // rather than five that switch on and off.
  const active = TABS.findIndex(({ to }) =>
    to === '/'
      ? pathname === '/' ||
        pathname.startsWith('/day/') ||
        pathname === '/week' ||
        pathname.startsWith('/week/')
      : to === '/settings'
        ? pathname === '/settings' ||
          pathname.startsWith('/settings/') ||
          pathname === '/defaults' ||
          pathname.startsWith('/defaults/') ||
          pathname === '/favorites'
        : pathname === to || pathname.startsWith(`${to}/`),
  );

  return (
    <nav
      ref={ref}
      aria-label="Main"
      // Edge to edge on a phone; on anything wider, docked under the
      // content column rather than stretched across the whole window.
      // Opaque, never blurred: see BottomBar for what a blur costs here.
      className={`bg-surface border-line fixed inset-x-0 bottom-0 z-20 mx-auto border-t sm:max-w-lg sm:border-x ${
        inputFocused ? 'pointer-events-none hidden' : ''
      }`}
      style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
    >
      <ul className="relative mx-auto flex max-w-lg">
        {active >= 0 && (
          <li
            aria-hidden
            className="pointer-events-none absolute inset-y-0 left-0 flex items-start justify-center transition-transform duration-150 ease-(--ease-out)"
            style={{
              width: `${100 / TABS.length}%`,
              transform: `translateX(${active * 100}%)`,
            }}
          >
            <span className="bg-accent mt-0 h-0.5 w-8 rounded-b-full" />
          </li>
        )}
        {TABS.map(({ to, label, icon }) => (
          <li key={to} className="flex-1">
            <NavLink
              to={to}
              end={to === '/'}
              onClick={(e) => {
                // Tapping Add while already on it should put the cursor in the
                // search field rather than doing nothing. A changing value is
                // what makes the add screen notice a repeat tap at all.
                if (to === '/add' && pathname === '/add') {
                  e.preventDefault();
                  navigate(`/add?focus=${Date.now()}`, { replace: true });
                }
              }}
              className={({ isActive }) =>
                `press flex min-h-14 flex-col items-center justify-center gap-1 text-[11px] font-medium ${
                  isActive ? 'text-accent' : 'text-faint'
                }`
              }
            >
              {({ isActive }) => (
                <>
                  <svg
                    viewBox="0 0 24 24"
                    className="size-5"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={isActive ? 2.2 : 1.8}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden
                  >
                    <path d={icon} />
                  </svg>
                  {label}
                </>
              )}
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}
