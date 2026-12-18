// 0X_DENS TruthLab — Module 01: Face Scanner.
// Webcam/demo frames -> MediaPipe FaceLandmarker (477 landmarks) -> geometric metrics,
// movement tracking and descriptive expression observations. Never a lie detector.

import {
  $,
  assetUrl,
  setBadge,
  setChip,
  setMeter,
  setStatus,
  setText,
  showError,
  clearError,
  renderBars,
  toast,
  downloadJson,
  timestampSlug,
  clamp,
  round,
} from '../lib/ui.js';
import { openCamera, stopCamera, explainCameraError } from '../lib/camera.js';
import { loadFaceLandmarker, detectFaceLandmarks, nextDetectTimestamp } from '../vision/faceEngine.js';
import { computeFaceMetrics, FaceTracker } from '../core/faceMetrics.js';
import { ExpressionEngine, buildObservations, OBSERVATION_DISCLAIMER } from '../core/expressions.js';

// --- landmark drawing sets (MediaPipe FaceMesh topology) --------------------
const OVAL = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109];
const EYE_L = [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246];
const EYE_R = [362, 382, 381, 380, 374, 373, 372, 371, 263, 466, 388, 387, 386, 385, 384, 398];
const BROW_L = [70, 63, 105, 66, 107, 55, 65, 52, 53, 46];
const BROW_R = [300, 293, 334, 296, 336, 285, 295, 282, 283, 276];
const LIPS_OUT = [61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 409, 270, 269, 267, 0, 37, 39, 40, 185, 61];
const LIPS_IN = [78, 95, 88, 178, 87, 14, 317, 402, 318, 324, 308, 191, 80, 81, 82, 13, 312, 311, 310, 415, 78];

const MAX_LOG_ITEMS = 40;

export function initFaceModule() {
  const faceVideo = $('faceVideo');
  const faceCanvas = $('faceCanvas');
  const faceStage = $('faceStage');
  const ctx = faceCanvas.getContext('2d');

  const st = {
    running: false,
    mode: null, // 'camera' | 'demo'
    busy: false,
    rafId: 0,
    stream: null,
    landmarker: null,
    engine: new ExpressionEngine(),
    tracker: new FaceTracker(),
    demoImg: null,
    demoCanvas: null,
    startedAt: 0,
    framesAnalyzed: 0,
    validFrames: 0,
    wasTracked: false,
    fps: 0,
    fpsCount: 0,
    fpsT: 0,
    lastUiT: 0,
    lastSparkT: 0,
    lastObsT: 0,
    motionHistory: [],
    log: [],
    lastExpression: null,
    lastMetrics: null,
    lastSummary: null,
    sessionSnapshot: null,
  };

  // ------------------------------------------------------------------ UI ---
  function setLoading(show, title, text, frac) {
    const loading = $('faceLoading');
    loading.hidden = !show;
    if (title) setText('faceLoadingTitle', title);
    if (text) setText('faceLoadingText', text);
    if (typeof frac === 'number') setMeter($('faceProgress'), frac);
  }

  function setControls({ busy, running }) {
    $('faceStart').disabled = busy || running;
    $('faceDemo').disabled = busy || running;
    $('faceStop').disabled = busy || !running;
  }

  function setStageLive(on) {
    $('facePlaceholder').hidden = on;
  }

  function resetLivePanels() {
    setText('faceExprLabel', '—');
    setText('faceExprSecondary', 'Awaiting a face with neutral calibration.');
    setText('faceExprConfText', '—');
    setMeter($('faceExprConf'), 0);
    renderBars($('faceScores'), []);
    setText('faceState', 'Idle');
    setChip($('faceState'), 'Idle', 'idle');
    setText('faceTrackChip', 'waiting');
    setChip($('faceTrackChip'), 'waiting', 'idle');
    setText('faceCalibChip', 'calibrating');
    setChip($('faceCalibChip'), 'calibrating', 'idle');
    setText('faceSampleChip', '0 frames');
    setChip($('faceSampleChip'), '0 frames', 'idle');
    for (const id of ['fmYaw', 'fmPitch', 'fmRoll', 'fmRotTravel', 'fmPath', 'fmSpeed', 'fmBlinks', 'fmJitter', 'fmMotion', 'fmFps', 'fmFaceSize']) {
      setText(id, '—');
    }
    setText('fmSamples', '0');
    setText('fmValid', '0');
    setMeter($('faceCalib'), 0);
    setText('faceCalibText', 'Baseline not captured yet.');
    $('faceRecalibrate').hidden = true;
    drawSpark();
  }

  function renderLog() {
    const list = $('faceObservations');
    list.replaceChildren();
    if (!st.log.length) {
      const li = document.createElement('li');
      li.className = 'muted';
      li.textContent = st.running ? 'Scanning — observations appear here within a few seconds.' : 'Start the camera to begin logging observations.';
      list.appendChild(li);
      return;
    }
    for (const item of st.log) {
      const li = document.createElement('li');
      li.className = 'obs-item';
      const time = document.createElement('span');
      time.className = 'obs-time';
      time.textContent = `+${formatElapsed(item.at)}`;
      const text = document.createElement('span');
      text.className = 'obs-text';
      text.textContent = item.text;
      li.append(time, text);
      list.appendChild(li);
    }
  }

  function formatElapsed(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    const m = Math.floor(s / 60);
    return `${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  }

  function pushObservation(text) {
    if (!text) return;
    const at = st.startedAt ? performance.now() - st.startedAt : 0;
    const last = st.log[0];
    if (last && last.text === text && at - last.at < 6000) return; // debounce repeats
    st.log.unshift({ at, text });
    if (st.log.length > MAX_LOG_ITEMS) st.log.length = MAX_LOG_ITEMS;
    renderLog();
  }

  // ------------------------------------------------------------- overlay ---
  function scaleOf(w) {
    return Math.max(1, w / 640);
  }

  function drawPolyline(pts, w, h, close) {
    ctx.beginPath();
    for (let i = 0; i < pts.length; i += 1) {
      const p = pts[i];
      const x = p.x * w;
      const y = p.y * h;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    if (close) ctx.closePath();
    ctx.stroke();
  }

  function drawOverlay(landmarks, w, h, m, expression) {
    ctx.clearRect(0, 0, w, h);
    const k = scaleOf(w);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.shadowColor = 'rgba(34, 228, 255, 0.75)';

    // faint landmark dot field
    ctx.shadowBlur = 0;
    ctx.fillStyle = 'rgba(120, 200, 255, 0.34)';
    for (let i = 0; i < landmarks.length; i += 4) {
      const p = landmarks[i];
      ctx.beginPath();
      ctx.arc(p.x * w, p.y * h, 0.9 * k, 0, Math.PI * 2);
      ctx.fill();
    }

    // wireframe: oval, eyes, brows, lips
    ctx.strokeStyle = 'rgba(34, 228, 255, 0.82)';
    ctx.lineWidth = 1.6 * k;
    ctx.shadowBlur = 8 * k;
    drawPolyline(OVAL.map((i) => landmarks[i]), w, h, true);
    ctx.strokeStyle = 'rgba(143, 108, 255, 0.95)';
    ctx.lineWidth = 1.9 * k;
    drawPolyline(EYE_L.map((i) => landmarks[i]), w, h, true);
    drawPolyline(EYE_R.map((i) => landmarks[i]), w, h, true);
    ctx.strokeStyle = 'rgba(34, 228, 255, 0.7)';
    ctx.lineWidth = 1.4 * k;
    drawPolyline(BROW_L.map((i) => landmarks[i]), w, h, false);
    drawPolyline(BROW_R.map((i) => landmarks[i]), w, h, false);
    ctx.strokeStyle = 'rgba(255, 92, 226, 0.9)';
    ctx.lineWidth = 1.8 * k;
    drawPolyline(LIPS_OUT.map((i) => landmarks[i]), w, h, true);
    ctx.lineWidth = 1.1 * k;
    drawPolyline(LIPS_IN.map((i) => landmarks[i]), w, h, true);

    // face box corner brackets
    if (m) {
      const bx = m.box.x * w;
      const by = m.box.y * h;
      const bw = m.box.w * w;
      const bh = m.box.h * h;
      const c = Math.max(12, Math.min(bw, bh) * 0.16);
      ctx.shadowBlur = 0;
      ctx.strokeStyle = 'rgba(34, 228, 255, 0.55)';
      ctx.lineWidth = 2 * k;
      ctx.beginPath();
      ctx.moveTo(bx, by + c); ctx.lineTo(bx, by); ctx.lineTo(bx + c, by);
      ctx.moveTo(bx + bw - c, by); ctx.lineTo(bx + bw, by); ctx.lineTo(bx + bw, by + c);
      ctx.moveTo(bx + bw, by + bh - c); ctx.lineTo(bx + bw, by + bh); ctx.lineTo(bx + bw - c, by + bh);
      ctx.moveTo(bx + c, by + bh); ctx.lineTo(bx, by + bh); ctx.lineTo(bx, by + bh - c);
      ctx.stroke();
    }

    // label chip
    const label = expression
      ? `${expression.dominant.label} · ${Math.round(expression.confidence * 100)}%`
      : 'CALIBRATING NEUTRAL';
    ctx.font = `600 ${Math.round(13 * k)}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
    const tw = ctx.measureText(label).width;
    let lx = 14 * k;
    let ly = 16 * k;
    if (m) {
      lx = clamp(m.box.x * w, 0, w - tw - 26 * k);
      ly = clamp(m.box.y * h - 30 * k, 6 * k, h - 30 * k);
    }
    ctx.fillStyle = 'rgba(4, 9, 23, 0.78)';
    ctx.strokeStyle = 'rgba(34, 228, 255, 0.5)';
    ctx.lineWidth = 1 * k;
    ctx.beginPath();
    ctx.roundRect(lx, ly, tw + 18 * k, 22 * k, 5 * k);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#bff4ff';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, lx + 9 * k, ly + 11.5 * k);
  }

  function drawReticle(w, h, text) {
    ctx.clearRect(0, 0, w, h);
    const k = scaleOf(w);
    ctx.strokeStyle = 'rgba(34, 228, 255, 0.45)';
    ctx.lineWidth = 2 * k;
    ctx.setLineDash([10 * k, 8 * k]);
    const x = w * 0.26;
    const y = h * 0.16;
    const bw = w * 0.48;
    const bh = h * 0.68;
    const c = 26 * k;
    ctx.beginPath();
    ctx.moveTo(x, y + c); ctx.lineTo(x, y); ctx.lineTo(x + c, y);
    ctx.moveTo(x + bw - c, y); ctx.lineTo(x + bw, y); ctx.lineTo(x + bw, y + c);
    ctx.moveTo(x + bw, y + bh - c); ctx.lineTo(x + bw, y + bh); ctx.lineTo(x + bw - c, y + bh);
    ctx.moveTo(x + c, y + bh); ctx.lineTo(x, y + bh); ctx.lineTo(x, y + bh - c);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.font = `600 ${Math.round(13 * k)}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
    ctx.fillStyle = 'rgba(159, 198, 255, 0.85)';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, w / 2, y + bh + 20 * k);
    ctx.textAlign = 'start';
  }

  function drawSpark() {
    const spark = $('faceSpark');
    if (!spark) return;
    const w = spark.clientWidth || 300;
    if (spark.width !== w) spark.width = w;
    const h = spark.height;
    const g = spark.getContext('2d');
    g.clearRect(0, 0, w, h);
    g.strokeStyle = 'rgba(40, 74, 136, 0.5)';
    g.lineWidth = 1;
    for (let i = 1; i < 4; i += 1) {
      const y = (h * i) / 4;
      g.beginPath();
      g.moveTo(0, y);
      g.lineTo(w, y);
      g.stroke();
    }
    const hist = st.motionHistory;
    if (hist.length < 2) return;
    const grad = g.createLinearGradient(0, 0, w, 0);
    grad.addColorStop(0, '#22e4ff');
    grad.addColorStop(1, '#8f6cff');
    g.strokeStyle = grad;
    g.lineWidth = 1.8;
    g.beginPath();
    for (let i = 0; i < hist.length; i += 1) {
      const x = (i / (hist.length - 1)) * w;
      const y = h - 3 - (clamp(hist[i], 0, 100) / 100) * (h - 8);
      if (i === 0) g.moveTo(x, y);
      else g.lineTo(x, y);
    }
    g.stroke();
  }

  // ----------------------------------------------------------- live loop ---
  function trackerSummary(now) {
    const s = st.tracker.summary(now);
    return s;
  }

  function updateMetricsUI(now) {
    const s = trackerSummary(now);
    st.lastSummary = s;
    const pose = st.lastMetrics ? st.lastMetrics.pose : null;
    setText('fmYaw', pose ? `${round(pose.yaw, 1)}°` : '—');
    setText('fmPitch', pose ? `${round(pose.pitch, 1)}°` : '—');
    setText('fmRoll', pose ? `${round(pose.roll, 1)}°` : '—');
    setText('fmRotTravel', `${s.rotationTotal}°`);
    setText('fmPath', `${s.pathLength.toFixed(1)} fw`);
    setText('fmSpeed', `${s.peakSpeed.toFixed(1)} fw/s`);
    setText('fmBlinks', String(s.blinks));
    setText('fmJitter', s.jitter.toFixed(2));
    setText('fmMotion', s.motionIndex.toFixed(0));
    setText('fmFps', st.fps ? `${st.fps.toFixed(1)} fps` : '—');
    setText('fmSamples', String(st.framesAnalyzed));
    setText('fmValid', String(st.validFrames));
    setText('fmFaceSize', st.lastMetrics ? `${Math.round(st.lastMetrics.fw * 100)}%` : '—');
    setText('faceSampleChip', `${Math.min(engineSamples(), 24)} frames`);
    if (st.engine.calibrating) {
      setChip($('faceSampleChip'), `${engineSamples()} frames`, 'amber');
    } else {
      setChip($('faceSampleChip'), 'baseline locked', 'green');
    }
    setMeter($('faceCalib'), st.engine.calibrationProgress());
    if (st.engine.calibrating) {
      setText('faceCalibText', `Baseline: ${engineSamples()} / 24 neutral frames captured. Hold a relaxed face.`);
    } else {
      setText('faceCalibText', `Baseline captured (${st.engine.frames} scored frames). Expression scores are relative to it.`);
    }
  }

  function engineSamples() {
    return st.engine.calSamples ? st.engine.calSamples.length : 24;
  }

  function updateExpressionUI(exp) {
    if (!exp) return;
    setText('faceExprLabel', exp.dominant.label);
    setText(
      'faceExprSecondary',
      exp.second ? `Also showing ${exp.second.label} (${Math.round(exp.second.score * 100)}%). ${exp.dominant.hint}.` : `${exp.dominant.hint}.`,
    );
    setText('faceExprConfText', `${Math.round(exp.confidence * 100)}%`);
    setMeter($('faceExprConf'), exp.confidence);
    const top = exp.scores.slice(0, 5).map((s) => ({ label: s.label, value: s.score }));
    renderBars($('faceScores'), top);
  }

  function tick() {
    if (!st.running) return;
    st.rafId = requestAnimationFrame(tick);
    let source = null;
    let w = 0;
    let h = 0;
    if (st.mode === 'camera') {
      if (!faceVideo.videoWidth || faceVideo.readyState < 2) return;
      source = faceVideo;
      w = faceVideo.videoWidth;
      h = faceVideo.videoHeight;
    } else {
      if (!st.demoImg || !st.demoImg.complete || !st.demoCanvas) return;
      const dctx = st.demoCanvas.getContext('2d');
      dctx.drawImage(st.demoImg, 0, 0, st.demoCanvas.width, st.demoCanvas.height);
      source = st.demoCanvas;
      w = st.demoCanvas.width;
      h = st.demoCanvas.height;
    }
    if (faceCanvas.width !== w || faceCanvas.height !== h) {
      faceCanvas.width = w;
      faceCanvas.height = h;
    }

    const now = performance.now();
    st.framesAnalyzed += 1;
    st.fpsCount += 1;
    if (now - st.fpsT >= 500) {
      st.fps = (st.fpsCount * 1000) / (now - st.fpsT);
      st.fpsCount = 0;
      st.fpsT = now;
    }

    let landmarks = null;
    try {
      landmarks = detectFaceLandmarks(st.landmarker, source, nextDetectTimestamp());
    } catch (err) {
      abortWithError('Face tracking stopped', `The landmark model failed while processing frames: ${err?.message || 'unknown error'}. Try stopping and restarting the scanner.`);
      return;
    }

    if (!landmarks) {
      st.tracker.push(null, now);
      if (st.wasTracked) {
        st.wasTracked = false;
        pushObservation('Face left the frame — landmark tracking paused until a face returns.');
        drawReticle(w, h, 'ALIGN FACE TO CAMERA');
        setChip($('faceState'), 'Searching for face', 'amber');
        setChip($('faceTrackChip'), 'no face', 'amber');
      } else if (st.framesAnalyzed % 90 === 0) {
        drawReticle(w, h, 'ALIGN FACE TO CAMERA');
      }
      if (now - st.lastUiT > 180) {
        st.lastUiT = now;
        updateMetricsUI(now);
        if (st.log.length === 0 && st.framesAnalyzed === 60) {
          pushObservation('No face locked in frame — ask the person to face the camera in even lighting.');
        }
      }
      return;
    }

    let m;
    try {
      m = computeFaceMetrics(landmarks, { aspect: w / h });
    } catch (err) {
      return;
    }
    if (!m) return;

    st.lastMetrics = m;
    st.tracker.push(m, now);
    st.validFrames += 1;
    st.wasTracked = true;

    let exp = null;
    if (st.engine.calibrating) {
      const wasCalibrating = st.engine.calibrating;
      const locked = st.engine.observeForCalibration(m);
      if (wasCalibrating && locked) {
        pushObservation('Neutral baseline captured — expression scoring is now active.');
        toast('Neutral baseline captured — expression scoring active.');
        $('faceRecalibrate').hidden = false;
        setChip($('faceCalibChip'), 'calibrated', 'green');
      }
    }
    if (!st.engine.calibrating) {
      exp = st.engine.update(m);
      st.lastExpression = exp;
    }
    drawOverlay(landmarks, w, h, m, exp);

    // throttled numeric UI
    if (now - st.lastUiT > 130) {
      st.lastUiT = now;
      if (exp) {
        updateExpressionUI(exp);
        setChip($('faceState'), 'Tracking · live', 'cyan');
        setChip($('faceTrackChip'), 'tracking', 'green');
      } else {
        setText('faceExprLabel', 'Calibrating neutral');
        setText('faceExprSecondary', 'Hold a relaxed, forward-facing expression for about a second.');
        setText('faceExprConfText', `${Math.round(st.engine.calibrationProgress() * 100)}%`);
        setMeter($('faceExprConf'), st.engine.calibrationProgress());
        setChip($('faceState'), 'Calibrating', 'amber');
        setChip($('faceTrackChip'), 'tracking', 'green');
      }
      updateMetricsUI(now);
    }

    // sparkline history
    if (now - st.lastSparkT > 110) {
      st.lastSparkT = now;
      const s = st.lastSummary;
      if (s) {
        st.motionHistory.push(s.motionIndex);
        if (st.motionHistory.length > 90) st.motionHistory.shift();
        drawSpark();
      }
    }

    // periodic observations
    if (now - st.lastObsT > 1500) {
      st.lastObsT = now;
      const summary = trackerSummary(now);
      const lines = buildObservations({ expression: exp, tracker: summary, tracked: true, fps: st.fps });
      for (const line of lines.slice(0, 4)) pushObservation(line);
    }
  }

  // --------------------------------------------------------- session ctl ---
  function beginSession(mode) {
    st.mode = mode;
    st.running = true;
    st.busy = false;
    st.engine = new ExpressionEngine();
    st.tracker = new FaceTracker();
    st.startedAt = performance.now();
    st.framesAnalyzed = 0;
    st.validFrames = 0;
    st.wasTracked = false;
    st.fps = 0;
    st.fpsCount = 0;
    st.fpsT = st.startedAt;
    st.lastUiT = 0;
    st.lastSparkT = 0;
    st.lastObsT = 0;
    st.motionHistory = [];
    st.log = [];
    st.lastExpression = null;
    st.lastMetrics = null;
    st.lastSummary = null;
    setControls({ busy: false, running: true });
    setChip($('faceCalibChip'), 'calibrating', 'amber');
    $('faceRecalibrate').hidden = true;
    renderLog();
    updateMetricsUI(performance.now());
    if (st.rafId) cancelAnimationFrame(st.rafId);
    st.rafId = requestAnimationFrame(tick);
  }

  function stopSession({ keepBadge = false } = {}) {
    if (st.rafId) cancelAnimationFrame(st.rafId);
    st.rafId = 0;
    const wasRunning = st.running;
    st.running = false;
    st.busy = false;
    if (st.mode === 'demo' && st.demoImg) {
      st.demoImg.remove();
    }
    st.demoImg = null;
    st.demoCanvas = null;
    faceStage.classList.remove('is-demo', 'is-demo-live');
    faceStage.classList.add('is-mirrored');
    stopCamera(faceVideo, st.stream);
    st.stream = null;
    if (wasRunning) finalizeReportSnapshot();
    setStageLive(false);
    setBadge($('faceBadge'), 'OFFLINE', 'ok');
    setLoading(false);
    setControls({ busy: false, running: false });
    ctx.clearRect(0, 0, faceCanvas.width, faceCanvas.height);
    setChip($('faceState'), 'Stopped', 'idle');
    setChip($('faceTrackChip'), 'waiting', 'idle');
    setStatus('FACE SCANNER · STANDBY', 'idle');
    if (!st.log.length) renderLog();
    if (st.sessionSnapshot) $('faceReport').disabled = false;
  }

  function finalizeReportSnapshot() {
    const now = Date.now();
    const summaryNow = st.tracker.summary(now);
    const durationSeconds = st.mode ? round((performance.now() - st.startedAt) / 1000, 1) : 0;
    st.sessionSnapshot = {
      module: 'face-scanner',
      mode: st.mode === 'demo' ? 'demo-portrait' : 'live-camera',
      durationSeconds,
      framesAnalyzed: st.framesAnalyzed,
      validFrames: st.validFrames,
      fps: round(st.fps, 1),
      baseline: st.engine.getBaseline(),
      tracker: {
        rotationTotalDeg: summaryNow.rotationTotal,
        rotationRangeDeg: summaryNow.rotationRange,
        pathLengthFaceWidths: summaryNow.pathLength,
        peakSpeedFaceWidthsPerSec: summaryNow.peakSpeed,
        blinkEvents: summaryNow.blinks,
        blinksPerMinute: summaryNow.blinksPerMinute === null ? null : round(summaryNow.blinksPerMinute, 1),
        microJitter: summaryNow.jitter,
        motionIndex: summaryNow.motionIndex,
      },
      latestExpression: st.lastExpression
        ? {
            dominant: st.lastExpression.dominant,
            second: st.lastExpression.second,
            confidence: st.lastExpression.confidence,
            scores: st.lastExpression.scores,
          }
        : null,
      observations: st.log.map((o) => ({ sessionSeconds: round(o.at / 1000, 1), text: o.text })),
    };
  }

  function abortWithError(title, message) {
    stopSession();
    showError($('faceError'), title, message);
    toast(title, 'error');
    setBadge($('faceBadge'), 'ERROR', 'bad');
    setStatus('FACE SCANNER · ERROR', 'red');
  }

  async function ensureModel(setProgress) {
    if (st.landmarker) {
      setProgress('Face model ready', 0.55);
      return st.landmarker;
    }
    st.landmarker = await loadFaceLandmarker({
      onProgress: (label, frac) => setProgress(label, 0.12 + frac * 0.88),
    });
    return st.landmarker;
  }

  async function startCamera() {
    if (st.busy || st.running) return;
    st.mode = 'camera';
    if (st.rafId) cancelAnimationFrame(st.rafId);
    st.running = false;
    st.busy = true;
    clearError($('faceError'));
    setControls({ busy: true, running: false });
    setBadge($('faceBadge'), 'STARTING', 'warn');
    setLoading(true, 'Initialising face scanner', 'Requesting camera permission…', 0.05);
    setStatus('FACE SCANNER · STARTING', 'amber');
    try {
      const stream = await openCamera(faceVideo, { width: 1280, height: 720 });
      st.stream = stream;
      faceStage.classList.add('is-mirrored');
      faceStage.classList.remove('is-demo');
      const w = faceVideo.videoWidth || 640;
      const h = faceVideo.videoHeight || 480;
      faceCanvas.width = w;
      faceCanvas.height = h;
      faceStage.style.aspectRatio = `${w} / ${h}`;
      setLoading(true, 'Initialising face scanner', 'Loading face landmark model…', 0.2);
      await ensureModel((label, frac) => setLoading(true, 'Initialising face scanner', label, frac));
      setLoading(false);
      setStageLive(true);
      setBadge($('faceBadge'), 'LIVE · WEBCAM', 'ok');
      setStatus('FACE SCANNER · LIVE', 'live');
      showErrorPlaceholderReset();
      resetLivePanels();
      beginSession('camera');
    } catch (err) {
      stopCamera(faceVideo, st.stream);
      st.stream = null;
      st.busy = false;
      st.running = false;
      setLoading(false);
      setStageLive(false);
      setBadge($('faceBadge'), 'OFFLINE', 'ok');
      setControls({ busy: false, running: false });
      setStatus('FACE SCANNER · STANDBY', 'idle');
      showError($('faceError'), 'Face Scanner could not start', err?.userMessage || err?.message || explainCameraError(err));
    }
  }

  function showErrorPlaceholderReset() {
    /* placeholder visibility is handled by setStageLive(true) */
  }

  async function startDemo() {
    if (st.busy || st.running) return;
    st.mode = 'demo';
    if (st.rafId) cancelAnimationFrame(st.rafId);
    st.running = false;
    st.busy = true;
    clearError($('faceError'));
    setControls({ busy: true, running: false });
    setBadge($('faceBadge'), 'DEMO', 'warn');
    setLoading(true, 'Loading demo portrait', 'Fetching the bundled portrait image…', 0.08);
    setStatus('FACE SCANNER · DEMO', 'amber');
    try {
      const img = new Image();
      img.decoding = 'async';
      const loaded = new Promise((resolve, reject) => {
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('The demo portrait image could not be loaded from ./samples/portrait.jpg.'));
      });
      img.src = assetUrl('samples/portrait.jpg');
      await loaded;
      setLoading(true, 'Loading demo portrait', 'Loading face landmark model…', 0.25);
      await ensureModel((label, frac) => setLoading(true, 'Loading demo portrait', label, frac));

      // Fit the image into a 4:3 working canvas (no distortion).
      const maxW = 720;
      const scale = Math.min(1, maxW / img.naturalWidth);
      const cw = Math.max(64, Math.round(img.naturalWidth * scale));
      const ch = Math.max(64, Math.round(img.naturalHeight * scale));
      const off = document.createElement('canvas');
      off.width = cw;
      off.height = ch;

      // Offscreen source canvas drawn each tick (identity crop).
      const src = document.createElement('canvas');
      src.width = cw;
      src.height = ch;
      src.getContext('2d').drawImage(img, 0, 0, cw, ch);

      const demoImg = document.createElement('img');
      demoImg.className = 'demo-image';
      demoImg.src = img.src;
      demoImg.alt = 'Bundled demo portrait analysed by the face scanner';
      faceStage.insertBefore(demoImg, faceCanvas);
      faceStage.classList.remove('is-mirrored');
      faceStage.classList.add('is-demo', 'is-demo-live');

      st.demoImg = img;
      st.demoSource = src; // pre-drawn copy; tick() re-draws into st.demoCanvas
      st.demoCanvas = src;
      faceCanvas.width = cw;
      faceCanvas.height = ch;
      faceStage.style.aspectRatio = `${cw} / ${ch}`;

      setLoading(false);
      setStageLive(true);
      setBadge($('faceBadge'), 'DEMO · PORTRAIT', 'warn');
      setStatus('FACE SCANNER · DEMO', 'amber');
      resetLivePanels();
      beginSession('demo');
      pushObservation('Demo portrait loaded — a static face cannot express movement; pose and blink metrics stay near zero by design.');
    } catch (err) {
      st.busy = false;
      st.running = false;
      setLoading(false);
      setStageLive(false);
      setBadge($('faceBadge'), 'OFFLINE', 'ok');
      setControls({ busy: false, running: false });
      setStatus('FACE SCANNER · STANDBY', 'idle');
      showError($('faceError'), 'Demo mode could not start', err?.message || 'Unknown error while loading the demo portrait.');
    }
  }

  // -------------------------------------------------------------- events ---
  $('faceStart').addEventListener('click', startCamera);
  $('faceStop').addEventListener('click', () => stopSession());
  $('faceDemo').addEventListener('click', startDemo);
  $('faceRecalibrate').addEventListener('click', () => {
    if (!st.running) return;
    st.engine = new ExpressionEngine();
    st.lastExpression = null;
    $('faceRecalibrate').hidden = true;
    setChip($('faceCalibChip'), 'calibrating', 'amber');
    setText('faceExprLabel', 'Calibrating neutral');
    setText('faceExprSecondary', 'Hold a relaxed, forward-facing expression for about a second.');
    pushObservation('Recalibration started — hold a relaxed, neutral face for about a second.');
  });
  $('faceClearObservations').addEventListener('click', () => {
    st.log = [];
    renderLog();
  });
  $('faceReport').addEventListener('click', () => {
    if (!st.sessionSnapshot) finalizeReportSnapshot();
    if (!st.sessionSnapshot) return;
    const stamp = timestampSlug();
    downloadJson(`0xdens-truthlab-face-${stamp}.json`, {
      app: '0X_DENS TruthLab',
      module: 'face-scanner',
      generatedAt: new Date().toISOString(),
      disclaimer: OBSERVATION_DISCLAIMER,
      session: st.sessionSnapshot,
    });
    toast('Face session report downloaded.');
  });

  window.addEventListener('resize', () => drawSpark());
  renderBars($('faceScores'), []);

  return {
    activate() {
      if (!st.running) setStatus('FACE SCANNER · STANDBY', 'idle');
    },
    deactivate() {
      if (st.running || st.busy || st.stream) {
        if (st.rafId) cancelAnimationFrame(st.rafId);
        st.rafId = 0;
        if (st.running) finalizeReportSnapshot();
        stopSession();
      }
    },
  };
}
