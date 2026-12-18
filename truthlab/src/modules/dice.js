// 0X_DENS TruthLab — Module 02: Dice Scanner.
// Webcam -> scan box -> connected-component die segmentation + pip layout classification.
// Logged readings feed an experimental probability panel. Estimates describe camera
// observations only — they can never predict a genuinely random roll.

import {
  $, setBadge, setChip, setMeter, setStatus, setText, showError, clearError,
  renderBars, toast, downloadJson, timestampSlug, clamp,
} from '../lib/ui.js';
import { openCamera, stopCamera, explainCameraError } from '../lib/camera.js';
import { analyzeDiceFrame } from '../core/diceVision.js';
import { DiceStats, formatP } from '../core/diceStats.js';
import { loadOpenCv, crossCheckDieWithOpenCv } from '../vision/opencvEngine.js';

const STORE_KEY = 'truthlab.dice.v1';
const WORK_W = 320;
const ANALYZE_EVERY_MS = 85;
const MAX_SAVED_ROLLS = 400;

const ROI_PRESETS = {
  full: { x0: 0, y0: 0, x1: 1, y1: 1 },
  center: { x0: 0.14, y0: 0.06, x1: 0.86, y1: 0.94 },
  rect: { x0: 0.04, y0: 0.18, x1: 0.96, y1: 0.84 },
};

const QUALITY_LABELS = {
  ok: 'clean reading',
  uncertain: 'uncertain reading',
  'no-pips': 'pip pattern not recognised',
  'low-contrast': 'low contrast',
  'low-light': 'too dark',
  'no-die': 'searching for a die',
  invalid: 'frame not usable',
};

const DIE_GLYPHS = ['⚀', '⚁', '⚂', '⚃', '⚄', '⚅'];
const PIP_LAYOUTS = { 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };
const STATE_LABELS = { searching: 'searching for die', rolling: 'rolling', settled: 'settled', unstable: 'unstable reading' };
const STATE_KINDS = { searching: 'idle', rolling: 'warn', settled: 'ok', unstable: 'warn' };

const DEFAULT_REASON = 'The classifier segments the die, locates its pips with connected-component analysis and checks the pips against the six canonical dice layouts.';

const st = {
  active: false,
  starting: false,
  raf: 0,
  stream: null,
  // offscreen analysis frame
  work: null,
  wctx: null,
  workImg: null,
  ww: 0,
  wh: 0,
  // detection / motion state
  det: null,
  prevDie: null,
  prevTime: 0,
  energy: 0,
  rollingUntil: 0,
  stableKey: '',
  stableCount: 0,
  lastLogged: '',
  motionState: 'searching',
  frames: 0,
  // OpenCV optional cross-check
  cvState: 'idle', // idle | loading | ready | unavailable
  cvNote: '',
  lastCv: 0,
  // timing
  lastAnalyze: 0,
  lastDraw: 0,
  lastUI: 0,
  // history
  rolls: [],
  seq: 0,
  stats: new DiceStats(),
  // settings
  roi: 'center',
  mirror: false,
  autoCollect: true,
};

// ---------------------------------------------------------------------------
// Small DOM helpers
// ---------------------------------------------------------------------------
function setLoading(show, title, text, frac) {
  const el = $('diceLoading');
  if (!el) return;
  el.hidden = !show;
  if (!show) return;
  if (title) setText('diceLoadingTitle', title);
  if (text) setText('diceLoadingText', text);
  const meterEl = el.querySelector('.meter > i');
  if (meterEl && typeof frac === 'number') setMeter(meterEl, frac);
}

function setControls({ busy, running }) {
  const startBtn = $('diceStart');
  const stopBtn = $('diceStop');
  if (startBtn) startBtn.disabled = busy || running;
  if (stopBtn) stopBtn.disabled = busy || !running;
  const roi = $('diceRoi');
  if (roi) roi.disabled = busy || running;
  if (busy || !running) {
    const add = $('diceAddReading');
    if (add && (busy || !running)) add.disabled = true;
  }
}

function roundRect(ctx, x, y, w, h, rad) {
  const r0 = Math.min(rad, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + r0, y);
  ctx.arcTo(x + w, y, x + w, y + h, r0);
  ctx.arcTo(x + w, y + h, x, y + h, r0);
  ctx.arcTo(x, y + h, x, y, r0);
  ctx.arcTo(x, y, x + w, y, r0);
  ctx.closePath();
}

function truncateText(ctx, text, maxWidth) {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ctx.measureText(`${text.slice(0, mid)}…`).width <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  return `${text.slice(0, lo)}…`;
}

// ---------------------------------------------------------------------------
// Persistence
// ---------------------------------------------------------------------------
function saveState() {
  try {
    localStorage.setItem(
      STORE_KEY,
      JSON.stringify({
        v: 1,
        seq: st.seq,
        rolls: st.rolls.slice(-MAX_SAVED_ROLLS),
        settings: { roi: st.roi, mirror: st.mirror, auto: st.autoCollect },
      }),
    );
  } catch {
    /* Storage may be unavailable (private mode / quota) — session history still works. */
  }
}

function restoreState() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
    if (raw && Array.isArray(raw.rolls)) {
      st.rolls = raw.rolls
        .filter((r0) => r0 && Number.isInteger(r0.value) && r0.value >= 1 && r0.value <= 6)
        .map((r0, i) => ({
          n: Number.isInteger(r0.n) && r0.n > 0 ? r0.n : i + 1,
          value: r0.value,
          conf: clamp(Number(r0.conf) || 0, 0, 100),
          at: Number(r0.at) || Date.now(),
          src: r0.src === 'manual' ? 'manual' : 'auto',
        }))
        .slice(-MAX_SAVED_ROLLS);
      const maxN = st.rolls.reduce((m, r0) => Math.max(m, r0.n), 0);
      st.seq = Math.max(Number.isInteger(raw.seq) ? raw.seq : 0, maxN);
    }
    const s = raw?.settings;
    if (s) {
      if (ROI_PRESETS[s.roi]) st.roi = s.roi;
      st.mirror = !!s.mirror;
      st.autoCollect = s.auto !== false;
    }
  } catch {
    /* Corrupt storage is ignored; start fresh. */
  }
  rebuildStats();
}

// ---------------------------------------------------------------------------
// Stats & rendering
// ---------------------------------------------------------------------------
function rebuildStats() {
  const stats = new DiceStats();
  for (const r0 of st.rolls) stats.add(r0.value);
  st.stats = stats;
}

function renderDieFace(host, value) {
  if (!host) return;
  const valid = value >= 1 && value <= 6;
  const on = new Set(valid ? PIP_LAYOUTS[value] : []);
  const cells = host.children;
  for (let i = 0; i < cells.length; i++) cells[i].classList.toggle('on', on.has(i));
  host.classList.toggle('is-empty', !valid);
}

function renderHistory() {
  const host = $('diceHistory');
  if (!host) return;
  host.replaceChildren();
  if (!st.rolls.length) {
    const empty = document.createElement('li');
    empty.className = 'h-empty';
    empty.textContent = 'No rolls logged yet — hold a die steady inside the box or press “Add reading”.';
    host.appendChild(empty);
    return;
  }
  const frag = document.createDocumentFragment();
  for (const roll of st.rolls.slice(-80).reverse()) {
    const li = document.createElement('li');
    const idx = document.createElement('span');
    idx.className = 'h-idx';
    idx.textContent = `#${String(roll.n).padStart(3, '0')}`;
    const val = document.createElement('span');
    val.className = 'h-val';
    val.textContent = `${DIE_GLYPHS[roll.value - 1]} ${roll.value}`;
    const meta = document.createElement('span');
    meta.className = 'h-meta';
    meta.textContent = `${new Date(roll.at).toLocaleTimeString()} · ${roll.conf}% conf${roll.src === 'manual' ? ' · manual' : ''}`;
    li.append(idx, val, meta);
    frag.appendChild(li);
  }
  host.appendChild(frag);
}

function computeForecast(total) {
  if (!total) return { value: 1, probability: 0 };
  try {
    const f = st.stats.forecast();
    if (f && f.value >= 1 && f.value <= 6 && Number.isFinite(f.probability)) return f;
  } catch (err) {
    console.warn('[dice] forecast unavailable', err);
  }
  const counts = st.stats.counts;
  let best = 0;
  for (let i = 1; i < 6; i++) if (counts[i] > counts[best]) best = i;
  return { value: best + 1, probability: counts[best] / Math.max(1, total) };
}

function computeVerdict(total) {
  if (total < 12) {
    return { level: 'insufficient', label: 'insufficient data', text: 'Fewer than 12 logged rolls — no fairness verdict yet.' };
  }
  try {
    const v = st.stats.verdict();
    if (v && v.label && v.text) return v;
  } catch (err) {
    console.warn('[dice] verdict unavailable', err);
  }
  return {
    level: 'insufficient',
    label: 'insufficient data',
    text: 'The fairness check could not be computed for this sample.',
  };
}

function verdictChipKind(level) {
  const l = String(level || '').toLowerCase();
  if (l.includes('unusual') || l.includes('anomal') || l.includes('bias') || l.includes('warn')) return 'warn';
  if (l.includes('consistent') || l.includes('fair') || l.includes('ok')) return 'ok';
  return 'idle';
}

function renderStats() {
  const total = st.rolls.length;
  const counts = st.stats.counts;

  setChip($('diceTotalChip'), total === 0 ? '0 logged' : `${total} logged`, total ? 'ok' : 'idle');

  renderBars(
    $('diceBars'),
    counts.map((c, i) => ({
      label: `${DIE_GLYPHS[i]} Face ${i + 1}`,
      value: total ? c / total : 0,
      note: `${c}× observed · ${total ? Math.round((c / total) * 100) : 0}%`,
      top: false,
    })),
  );

  setText('diceTotal', String(total));
  setText('diceChi', st.stats.chiSquare().toFixed(2));
  setText('diceP', formatP(st.stats.pValue()));

  const fc = computeForecast(total);
  setText('diceForecastValue', total ? `Face ${fc.value} ${DIE_GLYPHS[fc.value - 1]}` : '–');
  setText('diceForecastProb', total ? `${Math.round(clamp(fc.probability || 0, 0, 1) * 100)}%` : '–');

  const verdict = computeVerdict(total);
  setChip($('diceVerdictChip'), verdict.label || 'insufficient data', verdictChipKind(verdict.level));
  setText('diceVerdict', verdict.text || '');

  setText(
    'diceForecastNote',
    total === 0
      ? 'Log rolls to build the empirical distribution. Until then there is nothing to estimate from.'
      : total < 12
        ? `Experimental estimate from only ${total} logged roll${total === 1 ? '' : 's'} — a small sample, so treat it as low-confidence.`
        : `Experimental estimate from ${total} logged rolls (posterior blend). It describes this camera setup only and cannot predict a genuinely random roll.`,
  );
}

function qualityLine(det, state) {
  if (!det) return 'Waiting for frames from the camera…';
  if (!det.die) {
    if (det.quality === 'low-light') return 'Too dark — add more light on the scan box.';
    if (det.quality === 'low-contrast') return 'Low contrast — use a matte die on a plain, contrasting surface.';
    return 'No die detected — place one physical die (face up) inside the scan box.';
  }
  const confPct = Math.round(clamp(det.confidence || 0, 0, 1) * 100);
  const q = QUALITY_LABELS[det.quality] || det.quality;
  if (state === 'rolling') return `${q} · in motion — hold the die still for a settled reading.`;
  if (det.value >= 1 && det.value <= 6) return `${q} · face ${det.value} at ${confPct}% confidence`;
  return `${q} — pip layout did not match a canonical face.`;
}

function updateLiveReadout() {
  if (!st.active) return;
  const det = st.det;
  const state = st.motionState || 'searching';
  const face = $('diceFace');

  setChip($('diceDieState'), STATE_LABELS[state] || state, STATE_KINDS[state] || 'idle');
  setText('dmState', state);
  setText('dmEnergy', st.energy.toFixed(2));

  const die = det?.die;
  if (die) {
    setText('dmCenter', `${Math.round(die.nx * 100)}%, ${Math.round(die.ny * 100)}%`);
    setText('dmSize', `${Math.round((die.ns || 0) * 100)}%`);
  } else {
    setText('dmCenter', '—');
    setText('dmSize', '—');
  }

  if (st.cvState === 'ready') setText('dmCvCheck', st.cvNote || 'ready');
  else if (st.cvState === 'loading') setText('dmCvCheck', 'loading…');
  else if (st.cvState === 'unavailable') setText('dmCvCheck', 'unavailable (optional)');
  else setText('dmCvCheck', 'standby');

  const conf = die ? clamp(det.confidence || 0, 0, 1) : 0;
  const value = die && det.value >= 1 && det.value <= 6 ? det.value : 0;
  setText('diceValue', value ? String(value) : '–');
  renderDieFace(face, value);
  setText('diceQuality', qualityLine(det, state));
  setText('diceReason', det?.reason || DEFAULT_REASON);
  setText('diceConfText', die ? `${Math.round(conf * 100)}% · ${QUALITY_LABELS[det.quality] || det.quality || 'reading'}` : '—');
  setMeter($('diceConf'), det && det.quality !== 'invalid' ? conf : 0);

  const addBtn = $('diceAddReading');
  if (addBtn) addBtn.disabled = !(value && conf >= 0.25 && state !== 'rolling');
}

function resetLiveReadout() {
  setText('diceValue', '–');
  renderDieFace($('diceFace'), 0);
  setText('diceQuality', 'Idle — waiting for camera.');
  setText('diceReason', DEFAULT_REASON);
  setText('diceConfText', '—');
  setMeter($('diceConf'), 0);
  setText('diceDieState', 'no camera');
  setChip($('diceDieState'), 'No die', 'idle');
  setText('dmState', '—');
  setText('dmEnergy', '—');
  setText('dmCenter', '—');
  setText('dmSize', '—');
  setText('dmFrames', String(st.frames || 0));
  setText('dmCvCheck', 'standby');
  const add = $('diceAddReading');
  if (add) add.disabled = true;
}

// ---------------------------------------------------------------------------
// Reading log actions
// ---------------------------------------------------------------------------
function logReading(value, confidence, source = 'auto') {
  if (!(value >= 1 && value <= 6)) return false;
  if (st.rolls.length >= MAX_SAVED_ROLLS) {
    st.rolls.shift();
    rebuildStats();
  }
  st.seq += 1;
  const roll = {
    n: st.seq,
    value: Math.round(value),
    conf: Math.round(clamp(confidence ?? 0, 0, 1) * 100),
    at: Date.now(),
    src: source,
  };
  st.rolls.push(roll);
  st.stats.add(roll.value);
  saveState();
  renderHistory();
  renderStats();
  return true;
}

function manualAdd() {
  const det = st.det;
  const ok =
    st.active &&
    det?.die &&
    det.value >= 1 &&
    det.value <= 6 &&
    clamp(det.confidence || 0, 0, 1) >= 0.25;
  if (!ok) {
    toast('No confident die reading right now — hold the die still inside the scan box.', 'error');
    return;
  }
  logReading(det.value, det.confidence, 'manual');
  // Suppress an immediate duplicate auto-log of the exact same settled reading.
  st.stableKey = String(det.value);
  st.stableCount = 1;
  st.lastLogged = String(det.value);
  toast(`Logged face ${det.value} · ${Math.round(clamp(det.confidence || 0, 0, 1) * 100)}% confidence.`, 'ok');
}

function undoLast() {
  if (!st.rolls.length) {
    toast('Nothing to undo — the roll log is empty.', 'info');
    return;
  }
  const removed = st.rolls.pop();
  rebuildStats();
  st.lastLogged = '';
  if (st.stableKey === String(removed.value)) st.stableCount = 0;
  saveState();
  renderHistory();
  renderStats();
  toast(`Removed face ${removed.value} (#${String(removed.n).padStart(3, '0')}).`, 'info');
}

function resetHistory() {
  if (!st.rolls.length) {
    toast('The roll log is already empty.', 'info');
    return;
  }
  st.rolls = [];
  st.seq = 0;
  rebuildStats();
  st.lastLogged = '';
  st.stableKey = '';
  st.stableCount = 0;
  saveState();
  renderHistory();
  renderStats();
  toast('Roll history cleared.', 'info');
}

function exportReport() {
  const total = st.rolls.length;
  const fc = computeForecast(total);
  const verdict = computeVerdict(total);
  const counts = st.stats.counts;
  const data = {
    app: '0X_DENS TruthLab',
    module: 'dice_scanner',
    generatedAt: new Date().toISOString(),
    methodology: {
      segmentation: 'Otsu luminance threshold + connected-component analysis inside the scan box',
      classification: 'pip count + canonical six-layout geometric scoring',
      statistics: 'empirical face frequencies blended with a Laplace-style posterior; chi-square fairness check (df = 5)',
    },
    disclaimer:
      'Experimental estimates derived from camera observations only. They describe this physical setup and cannot predict a random roll or prove intent.',
    total,
    faces: counts.map((c, i) => ({ face: i + 1, count: c, empirical: total ? c / total : 0, fairBaseline: 1 / 6 })),
    forecast: total ? { face: fc.value, probability: fc.probability } : null,
    fairness: { chiSquare: st.stats.chiSquare(), pValue: st.stats.pValue(), verdict: verdict.label },
    settings: { regionOfInterest: st.roi, mirrored: st.mirror, autoCollect: st.autoCollect },
    rolls: st.rolls,
  };
  downloadJson(`truthlab-dice-report-${timestampSlug()}.json`, data);
  toast('Dice report downloaded.', 'ok');
}

// ---------------------------------------------------------------------------
// Live camera pipeline
// ---------------------------------------------------------------------------
function waitForVideo(video, timeoutMs) {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    const check = () => {
      if (video.readyState >= 2 && video.videoWidth > 0) return resolve();
      if (performance.now() - started > timeoutMs) {
        return reject(new Error('The camera stream did not deliver frames in time. It may be held by another app.'));
      }
      setTimeout(check, 60);
    };
    check();
  });
}

function prepCv() {
  if (st.cvState === 'ready' || st.cvState === 'loading' || st.cvState === 'unavailable') return;
  st.cvState = 'loading';
  loadOpenCv()
    .then(() => {
      st.cvState = 'ready';
      st.cvNote = '';
    })
    .catch((err) => {
      st.cvState = 'unavailable';
      st.cvNote = '';
      console.warn('[dice] optional OpenCV cross-check unavailable', err);
    });
}

function analyzeFrame(video, now) {
  const ww = WORK_W;
  const wh = Math.max(120, Math.round((ww * (video.videoHeight || 9)) / Math.max(1, video.videoWidth || 16)));
  if (!st.work) {
    st.work = document.createElement('canvas');
    st.wctx = st.work.getContext('2d', { willReadFrequently: true });
  }
  if (st.work.width !== ww || st.work.height !== wh) {
    st.work.width = ww;
    st.work.height = wh;
  }
  try {
    st.wctx.drawImage(video, 0, 0, ww, wh);
  } catch {
    return;
  }
  let img;
  try {
    img = st.wctx.getImageData(0, 0, ww, wh);
  } catch {
    return;
  }
  st.workImg = img;
  st.ww = ww;
  st.wh = wh;

  const roi = ROI_PRESETS[st.roi] || ROI_PRESETS.full;
  let res;
  try {
    res = analyzeDiceFrame(img.data, ww, wh, { roi });
  } catch (err) {
    console.error('[dice] analysis failed', err);
    return;
  }
  if (!st.active) return;
  st.frames += 1;
  st.det = res;
  updateMotion(res, roi, now);
  setText('dmFrames', String(st.frames));
}

function updateMotion(res, roi, now) {
  const die = res.die;

  if (die) {
    if (st.prevDie && st.prevTime) {
      const dt = Math.max(0.02, (now - st.prevTime) / 1000);
      const ns = Math.max(0.02, die.ns || 0.05);
      const prevNs = Math.max(0.02, st.prevDie.ns || 0.05);
      const dist = Math.hypot(die.nx - st.prevDie.nx, die.ny - st.prevDie.ny) / ns; // die-widths travelled
      const sizeJump = Math.abs(ns - prevNs) / prevNs;
      const inst = dist / dt + sizeJump * 2.2;
      st.energy = st.energy ? st.energy * 0.72 + inst * 0.28 : inst;
      if (st.energy > 0.9 || dist > 0.45) st.rollingUntil = now + 850;
    } else {
      st.energy = 0;
    }
    st.prevDie = { nx: die.nx, ny: die.ny, ns: die.ns };
    st.prevTime = now;
  } else {
    st.prevDie = null;
    st.prevTime = 0;
    st.energy *= 0.8;
    if (st.energy < 0.02) st.energy = 0;
  }

  const rolling = now < st.rollingUntil;
  const conf = clamp(res.confidence || 0, 0, 1);
  const validFace = res.value >= 1 && res.value <= 6;
  let state;
  if (!die) state = 'searching';
  else if (rolling) state = 'rolling';
  else if (validFace && conf >= 0.3) state = 'settled';
  else state = 'unstable';

  if (rolling) {
    // A new motion event re-arms automatic logging.
    st.stableKey = '';
    st.stableCount = 0;
    st.lastLogged = '';
  }

  if (state === 'settled') {
    const key = String(res.value);
    if (key === st.stableKey) st.stableCount += 1;
    else {
      st.stableKey = key;
      st.stableCount = 1;
    }
    if (st.stableCount >= 4 && st.lastLogged !== key && st.autoCollect) {
      st.lastLogged = key;
      logReading(res.value, res.confidence, 'auto');
      toast(`Auto-logged face ${res.value} (${Math.round(conf * 100)}% confidence).`, 'ok');
    }
  } else {
    st.stableKey = '';
    st.stableCount = 0;
    if (state === 'searching') st.lastLogged = '';
  }
  st.motionState = state;

  // Optional OpenCV contour cross-check at a calm cadence.
  if (st.cvState === 'ready' && die && validFace && now - st.lastCv >= 1500 && st.workImg) {
    st.lastCv = now;
    try {
      const cvRes = crossCheckDieWithOpenCv(st.workImg, roi, die);
      if (cvRes && cvRes.ok) {
        const n = cvRes.contours ?? cvRes.contourCount ?? cvRes.count;
        st.cvNote = `contour ✓${Number.isFinite(n) ? ` (${n})` : ''} · face ${cvRes.value ?? '—'}`;
      } else {
        st.cvNote = 'no contour match';
      }
    } catch (err) {
      st.cvNote = 'check failed';
      console.warn('[dice] OpenCV cross-check failed', err);
    }
  }
}

function drawStage(video) {
  const cv = $('diceCanvas');
  if (!cv) return;
  const cw = video.videoWidth;
  const ch = video.videoHeight;
  if (!cw || !ch) return;
  if (cv.width !== cw || cv.height !== ch) {
    cv.width = cw;
    cv.height = ch;
  }
  const ctx = cv.getContext('2d');
  ctx.clearRect(0, 0, cw, ch);

  const roi = ROI_PRESETS[st.roi] || ROI_PRESETS.full;
  const sx = cw / (st.ww || WORK_W);
  const sy = ch / (st.wh || WORK_W);

  // Dim everything outside the scan box.
  ctx.save();
  ctx.fillStyle = 'rgba(3, 8, 20, 0.34)';
  ctx.fillRect(0, 0, cw, roi.y0 * ch);
  ctx.fillRect(0, roi.y1 * ch, cw, (1 - roi.y1) * ch);
  ctx.fillRect(0, roi.y0 * ch, roi.x0 * cw, (roi.y1 - roi.y0) * ch);
  ctx.fillRect(roi.x1 * cw, roi.y0 * ch, (1 - roi.x1) * cw, (roi.y1 - roi.y0) * ch);
  ctx.restore();

  // Scan-box frame with corner brackets.
  const rx = roi.x0 * cw;
  const ry = roi.y0 * ch;
  const rw = (roi.x1 - roi.x0) * cw;
  const rh = (roi.y1 - roi.y0) * ch;
  const accent = st.motionState === 'rolling' ? '#ffc857' : '#35e0ff';
  ctx.save();
  ctx.strokeStyle = 'rgba(53, 224, 255, 0.35)';
  ctx.lineWidth = Math.max(1.5, cw * 0.0022);
  ctx.setLineDash([cw * 0.018, cw * 0.013]);
  ctx.strokeRect(rx, ry, rw, rh);
  ctx.setLineDash([]);
  ctx.strokeStyle = accent;
  ctx.lineWidth = Math.max(3, cw * 0.006);
  ctx.lineCap = 'round';
  const arm = Math.min(rw, rh) * 0.11;
  const corners = [
    [rx, ry, 1, 1],
    [rx + rw, ry, -1, 1],
    [rx, ry + rh, 1, -1],
    [rx + rw, ry + rh, -1, -1],
  ];
  for (const [x, y, dx, dy] of corners) {
    ctx.beginPath();
    ctx.moveTo(x + dx * arm, y);
    ctx.lineTo(x, y);
    ctx.lineTo(x, y + dy * arm);
    ctx.stroke();
  }
  // Label the scan box state at its top-left.
  const boxFs = Math.max(12, ch * 0.032);
  ctx.font = `600 ${boxFs}px "JetBrains Mono", ui-monospace, monospace`;
  ctx.fillStyle = accent;
  ctx.textBaseline = 'bottom';
  ctx.fillText('SCAN BOX', rx + 4, Math.max(boxFs, ry - 6));
  ctx.restore();

  const det = st.det;
  const die = det?.die;
  if (die) {
    const x0 = die.x0 * sx;
    const y0 = die.y0 * sy;
    const w = (die.x1 - die.x0) * sx;
    const h = (die.y1 - die.y0) * sy;
    const confident = det.quality === 'ok' && (det.confidence || 0) >= 0.55;
    const color = confident ? '#39ffb0' : '#ffc857';

    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(2.5, cw * 0.005);
    roundRect(ctx, x0, y0, w, h, Math.min(w, h) * 0.12);
    ctx.stroke();

    // Pip overlay mapped to the canonical layout inside the detected die box.
    if (det.value >= 1 && det.value <= 6) {
      ctx.fillStyle = color;
      const radius = Math.max(2.5, Math.min(w, h) * 0.052);
      for (const idx of PIP_LAYOUTS[det.value]) {
        const col = idx % 3;
        const row = Math.floor(idx / 3);
        const px = x0 + w * ((col + 0.5) / 3);
        const py = y0 + h * ((row + 0.5) / 3);
        ctx.beginPath();
        ctx.arc(px, py, radius, 0, Math.PI * 2);
        ctx.fill();
      }
      // Centre crosshair.
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(1.5, cw * 0.0025);
      const cxp = x0 + w / 2;
      const cyp = y0 + h / 2;
      const tick = Math.max(5, Math.min(w, h) * 0.08);
      ctx.beginPath();
      ctx.moveTo(cxp - tick, cyp);
      ctx.lineTo(cxp + tick, cyp);
      ctx.moveTo(cxp, cyp - tick);
      ctx.lineTo(cxp, cyp + tick);
      ctx.stroke();
    }

    // Callout label above (or below) the box.
    const fs = Math.max(14, ch * 0.046);
    ctx.font = `600 ${fs}px "JetBrains Mono", ui-monospace, monospace`;
    const label = det.value
      ? `FACE ${det.value} · ${Math.round(clamp(det.confidence || 0, 0, 1) * 100)}%`
      : `DIE · ${QUALITY_LABELS[det.quality] || det.quality || 'reading'}`;
    const tw = Math.min(ctx.measureText(label).width + fs * 0.9, cw - x0 - 6);
    const lh = fs * 1.5;
    let ly = y0 - lh - fs * 0.35;
    if (ly < 4) ly = Math.min(ch - lh - 4, y0 + h + fs * 0.35);
    ctx.fillStyle = 'rgba(4, 9, 23, 0.82)';
    roundRect(ctx, x0, ly, tw, lh, 6);
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(1.2, cw * 0.0022);
    roundRect(ctx, x0, ly, tw, lh, 6);
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.textBaseline = 'middle';
    ctx.fillText(truncateText(ctx, label, tw - fs * 0.5), x0 + fs * 0.45, ly + lh / 2);
    ctx.restore();
  }

  // Bottom status strip with the classifier reason.
  if (det) {
    const fs = Math.max(12, ch * 0.034);
    ctx.save();
    ctx.font = `500 ${fs}px "JetBrains Mono", ui-monospace, monospace`;
    ctx.textBaseline = 'alphabetic';
    const line = det.reason || QUALITY_LABELS[det.quality] || '';
    if (line) {
      ctx.fillStyle = 'rgba(3, 8, 20, 0.72)';
      const th = fs * 1.8;
      roundRect(ctx, cw * 0.02, ch - th - ch * 0.015, cw * 0.96, th, 6);
      ctx.fill();
      ctx.fillStyle = 'rgba(233, 244, 255, 0.88)';
      ctx.fillText(truncateText(ctx, line, cw * 0.9), cw * 0.04, ch - ch * 0.015 - fs * 0.55);
    }
    ctx.restore();
  }
}

function tick(now) {
  if (!st.active) return;
  st.raf = requestAnimationFrame(tick);
  const video = $('diceVideo');
  if (!video || video.readyState < 2 || !video.videoWidth) return;

  if (now - st.lastAnalyze >= ANALYZE_EVERY_MS) {
    st.lastAnalyze = now;
    analyzeFrame(video, now);
  }
  if (now - st.lastDraw >= 33) {
    st.lastDraw = now;
    drawStage(video);
  }
  if (now - st.lastUI >= 120) {
    st.lastUI = now;
    updateLiveReadout();
  }
}

async function start() {
  if (st.active || st.starting) return;
  st.starting = true;
  clearError($('diceError'));
  setControls({ busy: true, running: false });
  setLoading(true, 'Starting camera', 'Waiting for camera permission…', 0.08);
  setChip($('diceDieState'), 'starting', 'idle');
  setBadge($('diceBadge'), 'REQUESTING CAMERA', 'warn');
  setStatus('Dice Scanner · requesting camera', 'idle');

  const stage = $('diceStage');
  const video = $('diceVideo');
  const canvas = $('diceCanvas');
  const placeholder = $('dicePlaceholder');

  try {
    const stream = await openCamera(video, { width: 1280, height: 720 });
    if (!st.starting) {
      // Stop was pressed while the permission prompt was open.
      stopCamera(video, stream);
      return;
    }
    st.stream = stream;
    st.active = true;
    st.starting = false;
    stage.classList.add('is-live');
    setLoading(true, 'Warming up vision pipeline', 'Preparing the scan box and optional OpenCV cross-check…', 0.45);

    await waitForVideo(video, 6000);
    if (!st.active) return;

    const aspect = () => {
      if (video.videoWidth && video.videoHeight) stage.style.aspectRatio = `${video.videoWidth} / ${video.videoHeight}`;
    };
    aspect();
    video.addEventListener('loadedmetadata', aspect, { passive: true });

    // Fresh detection/motion state for each session.
    st.det = null;
    st.workImg = null;
    st.prevDie = null;
    st.prevTime = 0;
    st.energy = 0;
    st.rollingUntil = 0;
    st.stableKey = '';
    st.stableCount = 0;
    st.lastLogged = '';
    st.motionState = 'searching';
    st.frames = 0;
    st.lastAnalyze = 0;
    st.lastDraw = 0;
    st.lastUI = 0;
    st.lastCv = 0;
    st.cvNote = '';
    st.cvState = 'idle';

    stage.classList.toggle('is-mirrored', !!st.mirror);
    if (placeholder) placeholder.hidden = true;
    if (canvas) canvas.hidden = false;
    if (st.work) {
      /* keep the offscreen canvas; sized per frame */
    }
    prepCv();

    setLoading(true, 'Scan box ready', 'First frames are being analysed…', 0.85);
    setBadge($('diceBadge'), 'LIVE CAMERA', 'ok');
    setControls({ busy: false, running: true });
    setStatus('Dice Scanner · live camera', 'ok');

    // Give the loop a first frame before dismissing the loader.
    st.raf = requestAnimationFrame(tick);
    await new Promise((res) => setTimeout(res, 420));
    if (!st.active) return;
    setLoading(false);
    updateLiveReadout();
    toast('Camera live — place a die inside the scan box. Auto-logging arms once the die settles.', 'info');
  } catch (err) {
    st.active = false;
    st.starting = false;
    cancelAnimationFrame(st.raf);
    st.raf = 0;
    setLoading(false);
    if (video) stopCamera(video, st.stream);
    st.stream = null;
    stage.classList.remove('is-live');
    setControls({ busy: false, running: false });
    resetLiveReadout();
    setBadge($('diceBadge'), 'CAMERA OFFLINE', 'warn');
    const info = explainCameraError(err);
    const title = info?.title || 'Camera unavailable';
    const message = info?.message || info?.text || (err?.message ?? String(err));
    showError($('diceError'), title, message);
    setStatus('Dice Scanner · camera unavailable', 'error');
  }
}

function stop() {
  const wasActive = st.active || st.starting;
  st.active = false;
  st.starting = false;
  if (st.raf) cancelAnimationFrame(st.raf);
  st.raf = 0;

  const video = $('diceVideo');
  const stage = $('diceStage');
  const canvas = $('diceCanvas');
  const placeholder = $('dicePlaceholder');
  if (video) stopCamera(video, st.stream);
  st.stream = null;

  // Clear the overlay canvas and restore the idle placeholder.
  if (canvas) {
    try {
      const ctx = canvas.getContext('2d');
      if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
    } catch {
      /* ignore */
    }
    canvas.hidden = true;
  }
  if (stage) stage.classList.remove('is-live');
  if (placeholder) placeholder.hidden = false;

  st.det = null;
  st.workImg = null;
  st.prevDie = null;
  st.energy = 0;
  st.rollingUntil = 0;
  st.stableKey = '';
  st.stableCount = 0;
  st.lastLogged = '';
  st.motionState = 'searching';

  setLoading(false);
  setControls({ busy: false, running: false });
  resetLiveReadout();
  setBadge($('diceBadge'), 'CAMERA OFF', 'idle');
  if (wasActive) {
    setStatus('Dice Scanner · idle', 'idle');
    toast('Dice scanner stopped.', 'info');
  }
}

// ---------------------------------------------------------------------------
// Module lifecycle
// ---------------------------------------------------------------------------
export function initDiceModule() {
  restoreState();
  const roiSel = $('diceRoi');
  const mirrorCb = $('diceMirror');
  const autoCb = $('diceAutoCollect');
  if (roiSel) roiSel.value = st.roi;
  if (mirrorCb) mirrorCb.checked = st.mirror;
  if (autoCb) autoCb.checked = st.autoCollect;

  renderHistory();
  renderStats();
  resetLiveReadout();
  setBadge($('diceBadge'), 'CAMERA OFF', 'idle');
  setChip($('diceTotalChip'), st.rolls.length ? `${st.rolls.length} logged` : '0 logged', st.rolls.length ? 'ok' : 'idle');

  $('diceStart')?.addEventListener('click', start);
  $('diceStop')?.addEventListener('click', stop);

  $('diceAddReading')?.addEventListener('click', manualAdd);
  $('diceUndo')?.addEventListener('click', undoLast);
  $('diceResetHistory')?.addEventListener('click', resetHistory);
  $('diceReport')?.addEventListener('click', exportReport);

  roiSel?.addEventListener('change', () => {
    const next = roiSel.value;
    st.roi = ROI_PRESETS[next] ? next : 'center';
    // A changed scan box is a new scene: re-arm detection and auto-logging.
    st.prevDie = null;
    st.rollingUntil = 0;
    st.stableKey = '';
    st.stableCount = 0;
    st.lastLogged = '';
    saveState();
    toast(`Scan box set to “${roiSel.selectedOptions?.[0]?.textContent || st.roi}”.`, 'info');
  });

  mirrorCb?.addEventListener('change', () => {
    st.mirror = !!mirrorCb.checked;
    $('diceStage')?.classList.toggle('is-mirrored', st.mirror);
    saveState();
  });

  autoCb?.addEventListener('change', () => {
    st.autoCollect = !!autoCb.checked;
    st.lastLogged = '';
    saveState();
    toast(st.autoCollect ? 'Auto-logging armed — settled readings will be recorded.' : 'Auto-logging paused — use “Add reading” to log manually.', 'info');
  });

  $('diceVideo')?.addEventListener('visibilitychange', () => {
    /* no-op hook kept for clarity: the loop checks document visibility itself */
  });
}

export function activateDiceModule() {
  setStatus('Dice Scanner · ready', 'idle');
  if (!st.active) setBadge($('diceBadge'), 'CAMERA OFF', 'idle');
}

export function deactivateDiceModule() {
  if (st.active || st.starting) stop();
}
