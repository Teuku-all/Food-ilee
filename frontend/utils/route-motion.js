import { getNavigationRevision } from './navigation.js';

// Page bodies that get an entrance when a route renders. Login, landing and the
// sign-in arrival keep their own choreography.
const pageBodies = '.fi-page, .mp-main, .tx-main, .ca-main, .co-main, .fi-guide-page';
const ENTER_MS = 1100;

let lastBody = null;
let lastRevision = 0;

/**
 * Watch #app for a newly rendered page body. The first body of a navigation rises
 * in with its sections staggered; a later body of the same navigation (loading
 * skeleton replaced by data) only cross-fades, so content does not jump twice.
 */
export function initRouteMotion(app = document.getElementById('app')) {
  if (!app) return;
  const observer = new MutationObserver(() => {
    const body = app.querySelector(pageBodies);
    if (!body || body === lastBody) return;
    lastBody = body;

    const revision = getNavigationRevision();
    const firstOfRoute = revision !== lastRevision;
    lastRevision = revision;

    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    if (document.documentElement.dataset.authMarketplaceArrival) return;

    const className = firstOfRoute ? 'fi-route-enter' : 'fi-route-refresh';
    body.classList.add(className);
    // Removing the class drops the transform, so fixed descendants and sticky
    // headers position against the viewport again.
    setTimeout(() => body.classList.remove(className), ENTER_MS);
  });
  observer.observe(app, { childList: true, subtree: true });
}
