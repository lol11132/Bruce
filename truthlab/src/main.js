// 0X_DENS TruthLab — application bootstrap and module router.
// Hash routes: #/face, #/dice, #/video. Only one module view is visible at a time;
// switching modules releases the webcam so the next scanner can acquire it cleanly.

import { $, setStatus, toast, downloadBlob } from './lib/ui.js';
import { initFaceModule } from './modules/face.js';
import { initDiceModule, activateDiceModule, deactivateDiceModule } from './modules/dice.js';
import { initVideoModule, activateVideoModule, deactivateVideoModule } from './modules/video.js';

const ROUTES = ['face', 'dice', 'video'];
const ROUTE_LABELS = { face: 'Face Scanner', dice: 'Dice Scanner', video: 'Video Analyzer' };
const DEFAULT_ROUTE = 'face';

const state = { route: null, face: null, video: null, initialized: false };

function parseRoute() {
  const raw = (location.hash || '')
    .replace(/^#\/?/, '')
    .split(/[?&/]/)[0]
    .trim()
    .toLowerCase();
  return ROUTES.includes(raw) ? raw : null;
}

function ensureInitialized() {
  if (state.initialized) return;
  state.initialized = true;
  try {
    state.face = initFaceModule();
  } catch (err) {
    console.error('[truthlab] Face module failed to initialise', err);
  }
  try {
    initDiceModule();
  } catch (err) {
    console.error('[truthlab] Dice module failed to initialise', err);
  }
  try {
    state.video = initVideoModule();
  } catch (err) {
    console.error('[truthlab] Video module failed to initialise', err);
  }
}

function deactivate(route) {
  if (route === 'face') {
    try {
      state.face?.deactivate?.();
    } catch (err) {
      console.warn('[truthlab] Face deactivate failed', err);
    }
  } else if (route === 'dice') {
    try {
      deactivateDiceModule();
    } catch (err) {
      console.warn('[truthlab] Dice deactivate failed', err);
    }
  } else if (route === 'video') {
    try {
      state.video?.deactivate?.();
      deactivateVideoModule();
    } catch (err) {
      console.warn('[truthlab] Video deactivate failed', err);
    }
  }
}

function activate(route) {
  if (route === 'face') {
    try {
      state.face?.activate?.();
    } catch (err) {
      console.warn('[truthlab] Face activate failed', err);
    }
  } else if (route === 'dice') {
    try {
      activateDiceModule();
    } catch (err) {
      console.warn('[truthlab] Dice activate failed', err);
    }
  } else if (route === 'video') {
    try {
      state.video?.activate?.();
      activateVideoModule();
    } catch (err) {
      console.warn('[truthlab] Video activate failed', err);
    }
  }
}

function renderRoute(route) {
  const active = ROUTES.includes(route) ? route : DEFAULT_ROUTE;
  if (state.route === active) return;
  const previous = state.route;
  if (previous) deactivate(previous);
  state.route = active;

  for (const r of ROUTES) {
    const section = document.querySelector(`.module[data-module="${r}"]`);
    if (section) section.hidden = r !== active;
    const tab = document.querySelector(`.tab[data-route="${r}"]`);
    if (tab) {
      const on = r === active;
      tab.classList.toggle('is-active', on);
      tab.classList.toggle('active', on);
      if (on) tab.setAttribute('aria-current', 'page');
      else tab.removeAttribute('aria-current');
    }
  }

  document.body.dataset.route = active;
  document.title = `${ROUTE_LABELS[active]} — 0X_DENS TruthLab`;
  activate(active);

  // Bring the new view to the top of the page.
  try {
    window.scrollTo({ top: 0, behavior: 'auto' });
  } catch {
    /* ignore */
  }
}

async function exportProject() {
  const btn = $('btnExport');
  if (btn) btn.disabled = true;
  toast('Preparing project export…', 'info');
  try {
    const res = await fetch(new URL('api/export.zip', document.baseURI), { cache: 'no-store' });
    if (!res.ok) throw new Error(`Export endpoint returned HTTP ${res.status}`);
    const blob = await res.blob();
    if (!blob.size) throw new Error('Export archive was empty');
    const cd = res.headers.get('Content-Disposition') || '';
    const match = /filename="?([^";]+)"?/i.exec(cd);
    downloadBlob(match ? match[1] : '0xdens-truthlab.zip', blob);
    toast('Project ZIP downloaded — full source plus the built app.', 'ok');
  } catch (err) {
    console.warn('[truthlab] export failed', err);
    toast(
      'Project export is provided by the bundled Node server (npm start). Open the app through that server to download the ZIP.',
      'error',
    );
  } finally {
    if (btn) btn.disabled = false;
  }
}

function boot() {
  ensureInitialized();

  const initial = parseRoute();
  if (!initial) {
    try {
      history.replaceState(null, '', `#/${DEFAULT_ROUTE}`);
    } catch {
      /* ignore */
    }
  }
  renderRoute(initial || DEFAULT_ROUTE);

  window.addEventListener('hashchange', () => {
    const r = parseRoute();
    if (!r) {
      try {
        history.replaceState(null, '', `#/${DEFAULT_ROUTE}`);
      } catch {
        /* ignore */
      }
    }
    renderRoute(r || DEFAULT_ROUTE);
  });

  $('btnExport')?.addEventListener('click', exportProject);

  // Reflect route in status chip until the active module overrides it.
  if (state.route === 'video' || state.route === 'dice' || state.route === 'face') {
    // Modules set their own status in activate(); this is a quiet fallback.
    const status = $('systemStatus');
    if (status && !status.textContent.trim()) setStatus('READY', 'idle');
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot, { once: true });
} else {
  boot();
}

export { renderRoute, parseRoute };
