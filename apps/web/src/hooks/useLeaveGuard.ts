import { useContext, useEffect } from 'react';
import { UNSAFE_NavigationContext } from 'react-router-dom';

type Navigator = Pick<React.ContextType<typeof UNSAFE_NavigationContext>['navigator'], 'push' | 'replace'>;
const LEAVE = 'Leave without saving your changes?';
const pathOf = (to: unknown) => (typeof to === 'string' ? to.split(/[?#]/)[0] : (to as { pathname?: string } | null)?.pathname) || window.location.pathname;

// The browser calls listeners on the window in the order they were added. This one is added when the app's files load, before the
// router starts, so it hears Back and Forward first and can keep them from the router.
let onPop: ((e: PopStateEvent) => void) | null = null;
if (typeof window !== 'undefined') window.addEventListener('popstate', (e) => onPop?.(e));

function install(navigator: Navigator): () => void {
  const here = window.location.pathname, { push, replace } = navigator, index = () => (window.history.state as { idx?: number } | null)?.idx ?? 0;
  let at = index(), returning = false;
  const leaves = (to: unknown) => pathOf(to) !== here && !window.confirm(LEAVE);
  navigator.push = (to, ...rest) => { if (!leaves(to)) { push.call(navigator, to, ...rest); at = index(); } };
  navigator.replace = (to, ...rest) => { if (!leaves(to)) { replace.call(navigator, to, ...rest); at = index(); } };
  // Back and Forward have already changed the address when we hear of them: ask before the router does, and step back again on "no".
  onPop = (e) => {
    if (returning) { returning = false; e.stopImmediatePropagation(); return; }
    if (window.location.pathname === here || window.confirm(LEAVE)) { at = index(); return; }
    e.stopImmediatePropagation(); returning = true; window.history.go(at - index() || 1);
  };
  const closing = (e: BeforeUnloadEvent) => e.preventDefault();
  window.addEventListener('beforeunload', closing);
  return () => {
    navigator.push = push; navigator.replace = replace;
    onPop = null; window.removeEventListener('beforeunload', closing);
  };
}

// Two unsaved things on one page (the form and the privacy policy) ask one question, not two.
let holders = 0, uninstall: (() => void) | null = null;

/**
 * Asks before unsaved work is lost: links and menus of the app, the browser's Back and Forward, and closing the tab.
 * Moving inside the same page (its tabs) is free. React Router's own `useBlocker` needs a data router, which Marbee does not use.
 */
export function useLeaveGuard(dirty: boolean) {
  const { navigator } = useContext(UNSAFE_NavigationContext);
  useEffect(() => {
    if (!dirty) return;
    holders += 1; uninstall ??= install(navigator);
    return () => { holders -= 1; if (!holders) { uninstall?.(); uninstall = null; } };
  }, [dirty, navigator]);
}
