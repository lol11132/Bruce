// 0X_DENS TruthLab — Module 03: Video Analyzer.
// Local video file -> evenly sampled frames -> FaceLandmarker + movement/expression analysis.
// YouTube URLs load as an embedded preview (frames cannot be read from the embed; transcript
// pasting still enables claim extraction). Facial behaviour is reported as observation only —
// never as evidence that someone is lying.

import {
  $, assetUrl, setChip, setBadge, setText, setMeter, setStatus, showError, clearError, toast,
  clamp, downloadText, downloadJson, timestampSlug,
} from '../lib/ui.js';
import { loadFaceLandmarker, detectFaceLandmarks } from '../vision/faceEngine.js';
import { computeFaceMetrics, FaceTracker, DEFAULT_BASELINE_EXPORT } from '../core/faceMetrics.js';
import { ExpressionEngine } from '../core/expressions.js';
import {
  normalizeTranscript, distributeWordTimings, activeWordIndex, buildCaptionSegments, formatTime,
} from '../core/transcript.js';
import { extractClaims, CLAIM_CATEGORY_LABELS, CLAIM_DISCLAIMER } from '../core/claims.js';

const METRIC_IDS = ['vaFrames', 'vaFaceRate', 'vaDominant', 'vaRotation', 'vaPath', 'vaSpeed', 'vaYaw', 'vaPitch', 'vaRoll', 'vaDuration'];
const METRIC_PLACEHOLDER = '—';

const state = {
  inited: false,
  active: false,
  source: null, // { kind: 'file', name, sample? } | { kind: 'youtube', id }
  objectUrl: null,
  pendingSample: false,
  analyzing: false,
  cancelRequested: false,
  landmarker: null,
  analysis: null,
  transcript: null,
  activeWordEl: -1,
  wordEls: [],
  claims: null,
  recognition: null,
  recognizing: false,
  recGen: 0,
  recLastError: null,
  liveSegments: [],
  liveInterim: '',
  initialClaimsMeta: '',
  initialFrameNote: '',
};

/* ------------------------------------------------------------------ */
/* small helpers                                                       */
/* ------------------------------------------------------------------ */

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function fmtNum(v) {
  const n = Number.isFinite(v) ? Math.round(v * 10) / 10 : 0;
  return String(n);
}

function medianOf(values) {
  const list = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!list.length) return null;
  const mid = list.length >> 1;
  return list.length % 2 ? list[mid] : (list[mid - 1] + list[mid]) / 2;
}

function getSpeechRecognition() {
  if (typeof window === 'undefined') return null;
  return window.SpeechRecognition || window.webkitSpeechRecognition || null;
}

function recognitionErrorNote(code) {
  const notes = {
    'not-allowed': 'Microphone permission was denied. Allow microphone access for this site and try again, or paste a transcript instead.',
    'service-not-allowed': 'Speech recognition is blocked by the browser or system settings. Paste a transcript instead.',
    'audio-capture': 'No microphone was found. Connect or enable a microphone and try again.',
    'no-speech': 'No speech was heard. Make sure the video plays audibly near the microphone, then try again.',
    network: 'Speech recognition needs a network connection and none was available. Paste a transcript instead.',
    'language-not-supported': 'The selected recognition language is not supported by this browser.',
    'bad-grammar': 'Speech recognition rejected the language configuration.',
    'not-supported': 'Speech recognition is not supported in this browser.',
    aborted: 'Speech recognition was stopped.',
  };
  return notes[code] || `Speech recognition stopped with an error (${code}). Paste a transcript instead.`;
}

function fileDuration() {
  const v = $('videoElement');
  if (!v || state.source?.kind !== 'file') return 0;
  return Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 0;
}

function explainVideoError(video) {
  const code = video?.error?.code;
  if (code === 1) return 'Loading of the video was aborted.';
  if (code === 2) return 'A network error interrupted the video while loading.';
  if (code === 3) return 'The browser could not decode this video. Try an MP4 with H.264 video, or a WebM file.';
  if (code === 4) return 'This video format or codec is not supported by your browser. Try an MP4 (H.264/AAC) or WebM file.';
  return 'The browser could not load this video. Try a different file or format (MP4 / WebM).';
}

/* ------------------------------------------------------------------ */
/* loading overlay                                                     */
/* ------------------------------------------------------------------ */

function showLoading(title, text, progress) {
  const overlay = $('videoLoading');
  if (!overlay) return;
  setText('videoLoadingTitle', title || 'Working…');
  setText('videoLoadingText', text || '');
  setMeter($('videoProgress'), clamp(Number(progress) || 0, 0, 1));
  overlay.hidden = false;
}

function updateLoading(text, progress) {
  if (text !== undefined) setText('videoLoadingText', text);
  setMeter($('videoProgress'), clamp(Number(progress) || 0, 0, 1));
}

function hideLoading() {
  const overlay = $('videoLoading');
  if (overlay) overlay.hidden = true;
}

/* ------------------------------------------------------------------ */
/* metric / timeline / strip rendering                                 */
/* ------------------------------------------------------------------ */

function resetMetrics() {
  METRIC_IDS.forEach((id) => setText(id, METRIC_PLACEHOLDER));
}

function renderTimeline(analysis) {
  const host = $('videoTimeline');
  if (!host) return;
  host.textContent = '';
  const frames = analysis?.frames || [];
  if (!frames.length) {
    const hint = document.createElement('span');
    hint.className = 'muted small';
    hint.textContent = 'Run an analysis to chart per-frame expression observations.';
    host.appendChild(hint);
    return;
  }
  frames.forEach((f) => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = `tl-chip${f.face ? '' : ' no-face'}`;
    chip.title = `Seek to ${f.t.toFixed(2)}s`;
    const time = document.createElement('b');
    time.textContent = formatTime(f.t);
    const label = document.createElement('span');
    label.textContent = f.face ? (f.dominant || 'face tracked') : 'no face';
    chip.append(time, label);
    chip.addEventListener('click', () => previewSeek(f.t));
    host.appendChild(chip);
  });
}

function renderStrip(analysis) {
  const host = $('videoStrip');
  if (!host) return;
  host.textContent = '';
  const frames = analysis?.frames || [];
  setChip($('videoStripChip'), `${frames.length} frame${frames.length === 1 ? '' : 's'}`, frames.length ? 'cyan' : 'idle');
  if (!frames.length) {
    const hint = document.createElement('span');
    hint.className = 'muted small';
    hint.textContent = 'Sampled frames will appear here after analysis.';
    host.appendChild(hint);
    return;
  }
  frames.forEach((f) => {
    const thumb = document.createElement('button');
    thumb.type = 'button';
    thumb.className = 'tl-thumb';
    thumb.title = `Seek to ${f.t.toFixed(2)}s`;
    if (f.dataUrl) {
      const img = document.createElement('img');
      img.src = f.dataUrl;
      img.alt = `Sampled frame at ${formatTime(f.t)}`;
      img.decoding = 'async';
      thumb.appendChild(img);
    }
    const cap = document.createElement('span');
    cap.textContent = `${formatTime(f.t)} · ${f.face ? (f.dominant || 'face') : 'no face'}`;
    thumb.appendChild(cap);
    thumb.addEventListener('click', () => previewSeek(f.t));
    host.appendChild(thumb);
  });
}

function renderAnalysis(analysis) {
  resetMetrics();
  const faces = analysis.faces;
  const sampled = analysis.sampled;
  const pct = sampled ? Math.round((faces / sampled) * 100) : 0;
  setText('vaFrames', String(sampled));
  setText('vaFaceRate', `${pct}%`);
  setText('vaDuration', `${fmtNum(analysis.duration)} s`);
  if (!faces) {
    setText('vaDominant', 'No face detected');
    setText(
      'videoFrameNote',
      `Sampled ${sampled} frame${sampled === 1 ? '' : 's'} across the ${fmtNum(analysis.duration)}s clip, but no face was detected. Try a clip with a visible, reasonably lit frontal face for facial movement analysis.`,
    );
  } else {
    const dominant = analysis.dominant;
    setText('vaDominant', dominant ? `${dominant.label} (${Math.round(dominant.share * 100)}%)` : METRIC_PLACEHOLDER);
    const s = analysis.summary || {};
    const rr = s.rotationRange || {};
    setText('vaRotation', `${fmtNum(s.rotationTotal)}°`);
    setText('vaPath', `${fmtNum(s.pathLength)} face-w`);
    setText('vaSpeed', `${fmtNum(s.peakSpeed)} widths/s`);
    setText('vaYaw', `${fmtNum(rr.yaw)}°`);
    setText('vaPitch', `${fmtNum(rr.pitch)}°`);
    setText('vaRoll', `${fmtNum(rr.roll)}°`);
    setText(
      'videoFrameNote',
      `${sampled} frames sampled evenly across the ${fmtNum(analysis.duration)}s clip; ${faces} contained a detectable face (${pct}%). Expression labels and movement describe observable facial behaviour only — they are never a truthfulness signal.`,
    );
  }
  renderTimeline(analysis);
  renderStrip(analysis);
}

/* ------------------------------------------------------------------ */
/* transcript rendering                                                */
/* ------------------------------------------------------------------ */

function renderTranscriptEmpty() {
  const box = $('transcriptText');
  if (!box) return;
  box.textContent = '';
  const span = document.createElement('span');
  span.className = 'muted';
  span.textContent = 'Nothing transcribed yet.';
  box.appendChild(span);
  state.wordEls = [];
  state.activeWordEl = -1;
}

function renderTranscript() {
  const box = $('transcriptText');
  if (!box) return;
  box.textContent = '';
  state.wordEls = [];
  state.activeWordEl = -1;
  const words = state.transcript?.words || [];
  if (!words.length) {
    renderTranscriptEmpty();
    return;
  }
  words.forEach((w, i) => {
    const span = document.createElement('span');
    span.className = `w${w.start !== null && w.start !== undefined ? ' is-timed' : ''}`;
    span.dataset.i = String(i);
    span.textContent = w.text;
    box.appendChild(span);
    box.appendChild(document.createTextNode(' '));
    state.wordEls.push(span);
  });
  box.scrollTop = 0;
}

function renderLiveTranscriptPreview() {
  const box = $('transcriptText');
  if (!box) return;
  box.textContent = '';
  state.wordEls = [];
  state.activeWordEl = -1;
  const segs = state.liveSegments || [];
  const interim = state.liveInterim || '';
  if (!segs.length && !interim) {
    const span = document.createElement('span');
    span.className = 'muted';
    span.textContent = 'Listening… start playing the video.';
    box.appendChild(span);
  } else {
    for (const seg of segs) {
      const span = document.createElement('span');
      span.textContent = `${seg.text} `;
      box.appendChild(span);
    }
    if (interim) {
      const span = document.createElement('span');
      span.className = 'muted';
      span.textContent = interim;
      box.appendChild(span);
    }
  }
  setText('transcriptStatus', `Listening… ${segs.length} segment${segs.length === 1 ? '' : 's'} captured. Play the clip audibly near the microphone.`);
}

/**
 * Store a normalised transcript, rendering words and enabling dependent actions.
 * When a clip with a known duration is loaded and the transcript has no timing,
 * word timings are estimated evenly across the clip so highlighting still works.
 */
function setTranscript(normalized, { sourceLabel = 'pasted transcript' } = {}) {
  if (!normalized || !normalized.text) {
    toast('That transcript was empty — paste some text or captions first.', 'error');
    return false;
  }
  let words = (normalized.words || []).map((w) => ({ ...w }));
  let timed = !!normalized.timed && words.some((w) => w.start !== null && w.start !== undefined);
  let estimated = false;
  const dur = fileDuration();
  if (!timed && dur > 0) {
    words = distributeWordTimings(words, dur);
    timed = true;
    estimated = true;
  }
  state.transcript = {
    text: normalized.text,
    words,
    timed,
    estimated,
    raw: normalized.text,
  };
  state.claims = null;
  renderClaims(null);
  setText('claimsMeta', state.initialClaimsMeta);
  renderTranscript();
  setChip($('transcribeChip'), timed ? 'transcript ready' : 'text ready', 'green');
  setText(
    'transcriptStatus',
    `${words.length} words · ${
      timed ? (estimated ? 'word timing estimated from clip length' : 'word timing from captions') : 'plain text (no word timing)'
    } · ${sourceLabel}`,
  );
  updateControls();
  return true;
}

function applyTranscript(raw, opts = {}) {
  const normalized = normalizeTranscript(raw);
  return setTranscript(normalized, opts);
}

function loadTranscriptFromInput() {
  const input = $('transcriptInput');
  const raw = input?.value || '';
  if (!raw.trim()) {
    toast('Paste a transcript or caption file first.', 'error');
    return;
  }
  const ok = applyTranscript(raw, { sourceLabel: 'pasted transcript' });
  if (ok && state.transcript && !state.transcript.timed) {
    toast('Plain-text transcript loaded without timings — load a clip (or timed captions) to highlight words against playback.', 'info');
  }
}

function buildSrtText() {
  const words = state.transcript?.words || [];
  const segments = buildCaptionSegments(words, { maxChars: 84, maxDur: 5 });
  if (!segments.length) return '';
  const pad = (n, len = 2) => String(n).padStart(len, '0');
  const stamp = (sec) => {
    const ms = Math.max(0, Math.round(sec * 1000));
    const h = Math.floor(ms / 3600000);
    const m = Math.floor((ms % 3600000) / 60000);
    const s = Math.floor((ms % 60000) / 1000);
    const r = ms % 1000;
    return `${pad(h)}:${pad(m)}:${pad(s)},${pad(r, 3)}`;
  };
  return segments
    .map((seg, i) => `${i + 1}\n${stamp(seg.start)} --> ${stamp(Math.max(seg.end, seg.start + 0.4))}\n${seg.text}\n`)
    .join('\n');
}

/* ------------------------------------------------------------------ */
/* claims rendering                                                    */
/* ------------------------------------------------------------------ */

function externalLink(href, label) {
  const a = document.createElement('a');
  a.href = href;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  a.textContent = label;
  return a;
}

function renderClaims(result) {
  const host = $('claimsList');
  if (!host) return;
  host.textContent = '';
  const claims = result?.claims || [];
  if (!result) {
    setChip($('claimsChip'), '0 flagged', 'idle');
    const p = document.createElement('p');
    p.className = 'muted';
    p.textContent = 'No claims extracted yet.';
    host.appendChild(p);
    return;
  }
  setChip($('claimsChip'), `${claims.length} flagged`, claims.length ? 'amber' : 'green');
  const metaParts = [`${claims.length} flagged of ${result.sentenceCount} sentences (${result.wordCount} words).`];
  if (result.droppedByLimit > 0) {
    metaParts.push(`${result.droppedByLimit} lower-ranked candidate${result.droppedByLimit === 1 ? '' : 's'} hidden.`);
  }
  metaParts.push(CLAIM_DISCLAIMER);
  setText('claimsMeta', metaParts.join(' '));
  if (!claims.length) {
    const p = document.createElement('p');
    p.className = 'muted';
    p.textContent = 'No sentences with verifiable assertions were detected in this transcript.';
    host.appendChild(p);
    return;
  }
  claims.forEach((c) => {
    const article = document.createElement('article');
    article.className = 'claim';
    article.dataset.id = c.id;

    const head = document.createElement('div');
    head.className = 'claim-head';
    const idEl = document.createElement('span');
    idEl.className = 'claim-id';
    const category = CLAIM_CATEGORY_LABELS[c.category] || c.category || 'Assertion';
    idEl.textContent = `${String(c.id).toUpperCase()} · ${category}${Number.isFinite(c.score) ? ` · score ${c.score.toFixed(2)}` : ''}`;
    const checkBtn = document.createElement('button');
    checkBtn.type = 'button';
    checkBtn.className = 'claim-check';
    checkBtn.textContent = 'Mark verified';
    checkBtn.title = 'Local checklist marker only — verification status is not stored.';
    checkBtn.addEventListener('click', () => {
      const on = article.classList.toggle('is-checked');
      checkBtn.classList.toggle('is-checked', on);
      checkBtn.textContent = on ? '✓ Marked verified' : 'Mark verified';
    });
    head.append(idEl, checkBtn);
    article.appendChild(head);

    const text = document.createElement('p');
    text.className = 'claim-text';
    text.textContent = `“${c.text}”`;
    article.appendChild(text);

    const reasons = Array.isArray(c.reasons) ? c.reasons : c.reasons ? [String(c.reasons)] : [];
    if (reasons.length) {
      const rp = document.createElement('p');
      rp.className = 'claim-reasons';
      rp.textContent = `Flagged because: ${reasons.join('; ')}.`;
      article.appendChild(rp);
    }

    const actions = document.createElement('div');
    actions.className = 'claim-actions';
    const query = String(c.text || '').slice(0, 160).replace(/["“”]/g, '').trim();
    actions.append(
      externalLink(`https://www.google.com/search?q=${encodeURIComponent(query)}`, 'Search this statement'),
      externalLink(`https://duckduckgo.com/?q=${encodeURIComponent(`fact check ${query}`)}`, 'Fact-check search'),
    );
    article.appendChild(actions);
    host.appendChild(article);
  });
}

function runClaimExtraction() {
  if (!state.transcript?.text) {
    toast('Add a transcript or captions first, then extract claims.', 'error');
    return;
  }
  try {
    const result = extractClaims(state.transcript.text, { maxClaims: 12 });
    state.claims = result;
    renderClaims(result);
    updateControls();
    if (state.active) {
      toast(
        result.claims.length
          ? `${result.claims.length} sentence${result.claims.length === 1 ? '' : 's'} flagged for fact-checking.`
          : 'No verifiable-assertion candidates were detected.',
        result.claims.length ? 'ok' : 'info',
      );
    }
  } catch (err) {
    console.error('[truthlab] claim extraction failed', err);
    showError($('videoError'), 'Claim extraction failed', String(err?.message || err));
    toast('Claim extraction could not complete.', 'error');
  }
}

function exportClaims() {
  if (!state.claims) return;
  const payload = {
    app: '0X_DENS TruthLab',
    generatedAt: new Date().toISOString(),
    source: state.source?.kind === 'youtube' ? { kind: 'youtube', id: state.source.id } : { kind: 'file', name: state.source?.name || null },
    disclaimer: CLAIM_DISCLAIMER,
    sentenceCount: state.claims.sentenceCount,
    wordCount: state.claims.wordCount,
    totalCandidates: state.claims.totalCandidates,
    droppedByLimit: state.claims.droppedByLimit,
    claims: state.claims.claims,
  };
  downloadJson(`truthlab-claims-${timestampSlug()}.json`, payload);
  toast('Claims list downloaded as JSON.', 'ok');
}

/* ------------------------------------------------------------------ */
/* controls state                                                      */
/* ------------------------------------------------------------------ */

function updateControls() {
  if (!state.inited) return;
  const busy = state.analyzing;
  const video = $('videoElement');
  const fileReady = state.source?.kind === 'file' && !!video && video.readyState >= 1 && !!video.videoWidth;
  const srSupported = !!getSpeechRecognition();

  const analyzeBtn = $('videoAnalyze');
  if (analyzeBtn) {
    analyzeBtn.disabled = busy || !fileReady;
    analyzeBtn.title =
      state.source?.kind === 'youtube'
        ? 'YouTube embeds cannot be read frame-by-frame here — paste the video transcript below to extract claims.'
        : '';
  }
  const cancelBtn = $('videoCancel');
  if (cancelBtn) cancelBtn.hidden = !busy;

  const vid = $('videoFile');
  if (vid) vid.disabled = busy;
  const sampleBtn = $('videoSample');
  if (sampleBtn) sampleBtn.disabled = busy;
  const ytLoad = $('videoYtLoad');
  if (ytLoad) ytLoad.disabled = busy;
  const ytUrl = $('videoYtUrl');
  if (ytUrl) ytUrl.disabled = busy;

  const transBtn = $('transcribeBtn');
  if (transBtn) {
    transBtn.hidden = state.recognizing;
    transBtn.disabled = busy || state.recognizing || !fileReady || !srSupported;
  }
  const stopBtn = $('transcribeStop');
  if (stopBtn) stopBtn.hidden = !state.recognizing;

  const tInput = $('transcriptInput');
  if (tInput) tInput.disabled = busy;
  const tLoad = $('transcriptLoadBtn');
  if (tLoad) tLoad.disabled = busy || !(tInput?.value || '').trim();
  const claimsRun = $('claimsRun');
  if (claimsRun) claimsRun.disabled = busy || !state.transcript?.text;
  const claimsExport = $('claimsExport');
  if (claimsExport) claimsExport.disabled = busy || !state.claims?.claims?.length;
  const dlTxt = $('transcriptDownloadTxt');
  if (dlTxt) dlTxt.disabled = busy || !state.transcript?.text;
  const dlSrt = $('transcriptDownloadSrt');
  if (dlSrt) dlSrt.disabled = busy || !state.transcript?.timed || !(state.transcript?.words?.length);
}

/* ------------------------------------------------------------------ */
/* source handling                                                     */
/* ------------------------------------------------------------------ */

function updateTranscribeSupportNote() {
  const note = $('transcribeUnsupported');
  if (!note) return;
  if (!getSpeechRecognition()) {
    note.hidden = false;
    note.textContent =
      'Live speech recognition is not available in this browser (Chrome or Edge required). Paste a transcript or caption file below — timed SRT / WebVTT and plain text both work.';
  } else {
    note.hidden = true;
  }
}

function resetForNewSource() {
  stopTranscription();
  clearError($('videoError'));
  state.transcript = null;
  state.claims = null;
  state.analysis = null;
  state.cancelRequested = false;
  hideLoading();

  resetMetrics();
  renderTimeline(null);
  renderStrip(null);
  renderClaims(null);
  setText('claimsMeta', state.initialClaimsMeta);
  setChip($('claimsChip'), '0 flagged', 'idle');
  setText('videoFrameNote', state.initialFrameNote);
  setChip($('videoAnalysisState'), 'Not analyzed', 'idle');
  setChip($('transcribeChip'), getSpeechRecognition() ? 'standby' : 'paste only', 'idle');
  setText('transcriptStatus', 'No transcript yet.');
  renderTranscriptEmpty();
  updateControls();
}

function setStageLive(live) {
  const stage = $('videoStage');
  const placeholder = $('videoPlaceholder');
  if (stage) stage.classList.toggle('is-live', live);
  if (placeholder) placeholder.hidden = live;
}

function describeDomError(err) {
  return String(err?.message || err);
}

function loadFileSource(file) {
  if (state.analyzing) {
    toast('Cancel the current analysis before loading another source.', 'info');
    return;
  }
  const video = $('videoElement');
  const looksVideo = (file?.type && file.type.startsWith('video/')) || /\.(mp4|m4v|webm|mov|ogv|ogg)$/i.test(file?.name || '');
  if (!file || !looksVideo) {
    showError($('videoError'), 'Unsupported file', 'Choose an MP4, WebM or MOV video file.');
    toast('That file does not look like a video — choose an MP4, WebM or MOV.', 'error');
    return;
  }
  resetForNewSource();
  state.pendingSample = false;
  clearError($('videoError'));

  // Stop any YouTube embed.
  const frame = $('videoYtFrame');
  if (frame) {
    frame.hidden = true;
    frame.removeAttribute('src');
  }
  if (state.objectUrl) {
    try {
      URL.revokeObjectURL(state.objectUrl);
    } catch {
      /* ignore */
    }
  }
  state.objectUrl = URL.createObjectURL(file);
  state.source = { kind: 'file', name: file.name || 'video' };

  try {
    video.pause();
  } catch {
    /* ignore */
  }
  video.hidden = false;
  video.removeAttribute('poster');
  video.src = state.objectUrl;
  video.load();
  setStageLive(true);
  setBadge($('videoBadge'), 'LOADING', 'warn');
  setText('videoFileMeta', `${file.name || 'video'} · ${(file.size / 1048576).toFixed(1)} MB`);
  setText('videoMeta', 'Loading video…');
  updateControls();
}

function loadSampleClip() {
  if (state.analyzing) {
    toast('Cancel the current analysis before loading another source.', 'info');
    return;
  }
  resetForNewSource();
  const video = $('videoElement');
  const frame = $('videoYtFrame');
  if (frame) {
    frame.hidden = true;
    frame.removeAttribute('src');
  }
  if (state.objectUrl) {
    try {
      URL.revokeObjectURL(state.objectUrl);
    } catch {
      /* ignore */
    }
    state.objectUrl = null;
  }
  state.source = { kind: 'file', name: 'sample.webm', sample: true };
  state.pendingSample = true;
  try {
    video.pause();
  } catch {
    /* ignore */
  }
  video.hidden = false;
  video.src = assetUrl('samples/sample.webm');
  video.load();
  setStageLive(true);
  setBadge($('videoBadge'), 'LOADING', 'warn');
  setText('videoFileMeta', 'Bundled sample clip (fictional demo)');
  setText('videoMeta', 'Loading bundled sample…');
  updateControls();
}

function parseYouTubeId(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  if (/^[A-Za-z0-9_-]{11}$/.test(raw)) return raw;
  let url;
  try {
    url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^(www\.|m\.)/i, '').toLowerCase();
  if (host !== 'youtube.com' && host !== 'youtu.be' && host !== 'youtube-nocookie.com') return null;
  let id = null;
  if (host === 'youtu.be') {
    id = url.pathname.split('/').filter(Boolean)[0] || null;
  } else if (url.searchParams.get('v')) {
    id = url.searchParams.get('v');
  } else {
    const parts = url.pathname.split('/').filter(Boolean);
    if (parts[0] && ['embed', 'shorts', 'v', 'live'].includes(parts[0].toLowerCase())) id = parts[1] || null;
  }
  return id && /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
}

function loadYouTubePreview(rawValue) {
  if (state.analyzing) {
    toast('Cancel the current analysis before loading another source.', 'info');
    return;
  }
  const id = parseYouTubeId(rawValue);
  if (!id) {
    showError(
      $('videoError'),
      'Invalid YouTube link',
      'Paste a full YouTube URL such as https://www.youtube.com/watch?v=XXXXXXXXXXX or a youtu.be short link.',
    );
    toast('That does not look like a valid YouTube URL.', 'error');
    return;
  }
  resetForNewSource();
  clearError($('videoError'));
  const video = $('videoElement');
  const frame = $('videoYtFrame');
  try {
    video.pause();
  } catch {
    /* ignore */
  }
  video.hidden = true;
  video.removeAttribute('src');
  try {
    video.load();
  } catch {
    /* ignore */
  }
  if (state.objectUrl) {
    try {
      URL.revokeObjectURL(state.objectUrl);
    } catch {
      /* ignore */
    }
    state.objectUrl = null;
  }
  state.source = { kind: 'youtube', id, url: `https://www.youtube-nocookie.com/embed/${id}` };
  if (frame) {
    frame.src = state.source.url;
    frame.hidden = false;
  }
  setStageLive(true);
  setBadge($('videoBadge'), 'YOUTUBE PREVIEW', 'idle');
  setText('videoFileMeta', '');
  setText('videoMeta', 'YouTube preview · paste a transcript below to extract claims');
  updateControls();
  toast('YouTube preview loaded — frames cannot be read from the embed, so paste a transcript to extract claims.', 'info');
}

/* ------------------------------------------------------------------ */
/* speech recognition                                                  */
/* ------------------------------------------------------------------ */

function stopTranscription() {
  const rec = state.recognition;
  state.recGen += 1; // invalidate any pending handlers
  state.recognition = null;
  state.recognizing = false;
  state.liveSegments = [];
  state.liveInterim = '';
  state.recLastError = null;
  if (rec) {
    try {
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      if (typeof rec.abort === 'function') rec.abort();
      else rec.stop();
    } catch {
      /* ignore */
    }
  }
  updateControls();
}

function finalizeRecognition() {
  const segs = state.liveSegments.slice();
  const errCode = state.recLastError;
  state.liveSegments = [];
  state.liveInterim = '';
  state.recLastError = null;
  const rec = state.recognition;
  state.recognition = null;
  state.recognizing = false;
  if (rec) {
    try {
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      rec.stop();
    } catch {
      /* ignore */
    }
  }
  updateControls();

  if (!segs.length) {
    setChip($('transcribeChip'), errCode ? 'error' : 'no speech', 'amber');
    setText('transcriptStatus', errCode ? recognitionErrorNote(errCode) : 'Nothing was recognised. Make sure the video plays audibly near the microphone, or paste a transcript instead.');
    renderTranscriptEmpty();
    if (state.active) toast(errCode ? recognitionErrorNote(errCode) : 'Speech recognition ended without capturing any text.', 'info');
    return;
  }

  const dur = fileDuration();
  const parts = [];
  for (let i = 0; i < segs.length; i += 1) {
    const seg = segs[i];
    const words = String(seg.text).split(/\s+/).filter(Boolean);
    if (!words.length) continue;
    const next = segs[i + 1];
    let end;
    if (next && Number.isFinite(next.t) && next.t > seg.t + 0.05) end = next.t;
    else end = seg.t + Math.max(0.75, words.length * 0.38);
    if (dur > 0) end = Math.min(end, dur);
    if (!(end > seg.t)) end = seg.t + Math.max(0.4, words.length * 0.25);
    const each = (end - seg.t) / words.length;
    parts.push({
      words: words.map((w, k) => ({
        text: w,
        start: Number((seg.t + k * each).toFixed(2)),
        duration: Number(each.toFixed(2)),
        conf: seg.conf ?? null,
      })),
    });
  }
  const rawText = segs.map((s) => s.text).join(' ');
  const normalized = normalizeTranscript(rawText, parts);
  normalized.timed = normalized.words.some((w) => w.start !== null && w.start !== undefined);
  const ok = setTranscript(normalized, { sourceLabel: 'browser speech recognition (timings approximate)' });
  if (ok) {
    toast('Speech recognition stopped — transcript added.', 'ok');
  } else {
    setChip($('transcribeChip'), 'error', 'amber');
    setText('transcriptStatus', 'The captured speech could not be turned into a transcript.');
  }
}

function startTranscription() {
  const SR = getSpeechRecognition();
  if (!SR) {
    toast('Speech recognition is not available in this browser — paste a transcript instead.', 'error');
    return;
  }
  if (state.recognizing) return;
  if (state.source?.kind !== 'file' || $('videoElement').readyState < 1) {
    toast('Load a local video file first — live recognition listens while the clip plays.', 'error');
    return;
  }
  let rec;
  try {
    rec = new SR();
  } catch (err) {
    toast(`Speech recognition could not start: ${describeDomError(err)}`, 'error');
    return;
  }
  const gen = state.recGen + 1;
  state.recGen = gen;
  state.recognition = rec;
  state.recognizing = true;
  state.liveSegments = [];
  state.liveInterim = '';
  state.recLastError = null;
  rec.lang = $('transcribeLang')?.value || 'en-US';
  rec.continuous = true;
  rec.interimResults = true;
  rec.maxAlternatives = 1;

  rec.onresult = (event) => {
    if (state.recGen !== gen) return;
    const v = $('videoElement');
    let interim = '';
    for (let i = event.resultIndex; i < event.results.length; i += 1) {
      const result = event.results[i];
      const txt = String(result[0]?.transcript || '').trim();
      if (!txt) continue;
      if (result.isFinal) {
        state.liveSegments.push({
          t: Number.isFinite(v.currentTime) ? v.currentTime : 0,
          text: txt,
          conf: Number.isFinite(result[0]?.confidence) ? result[0].confidence : null,
        });
      } else {
        interim += `${txt} `;
      }
    }
    state.liveInterim = interim.trim();
    renderLiveTranscriptPreview();
  };
  rec.onerror = (event) => {
    if (state.recGen !== gen) return;
    const code = event?.error || 'unknown';
    state.recLastError = code;
    if (code !== 'aborted') setText('transcriptStatus', recognitionErrorNote(code));
  };
  rec.onend = () => {
    if (state.recGen !== gen) return;
    finalizeRecognition();
  };

  try {
    rec.start();
  } catch (err) {
    state.recognition = null;
    state.recognizing = false;
    toast(`Speech recognition could not start: ${describeDomError(err)}`, 'error');
    updateControls();
    return;
  }
  setChip($('transcribeChip'), 'listening', 'amber');
  renderLiveTranscriptPreview();
  updateControls();
  toast('Listening… play the video audibly. Word timings are estimated from when each phrase is recognised.', 'info');
}

/* ------------------------------------------------------------------ */
/* frame analysis                                                      */
/* ------------------------------------------------------------------ */

function sampleTimestamps(duration) {
  if (!(duration > 0)) return [];
  if (duration < 0.4) return [Math.max(0, duration / 2)];
  const n = clamp(Math.round(duration * 2), 8, 24);
  const end = Math.max(0, duration - 0.05);
  const out = [];
  for (let i = 0; i < n; i += 1) {
    const t = ((i + 0.5) / n) * duration;
    out.push(Number(Math.min(end, Math.max(0, t)).toFixed(3)));
  }
  return [...new Set(out)];
}

function seekVideo(video, t) {
  return new Promise((resolve, reject) => {
    let done = false;
    const cleanup = () => {
      clearTimeout(timer);
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('error', onError);
    };
    const finish = (err) => {
      if (done) return;
      done = true;
      cleanup();
      if (err) reject(err);
      else resolve();
    };
    const onSeeked = () => finish();
    const onError = () => finish(new Error('Video seek failed'));
    const timer = setTimeout(() => finish(new Error('Timed out seeking video')), 6000);
    video.addEventListener('seeked', onSeeked);
    video.addEventListener('error', onError);
    try {
      video.currentTime = t;
    } catch (err) {
      finish(err);
    }
  });
}

function previewSeek(t) {
  const video = $('videoElement');
  if (state.source?.kind !== 'file' || state.analyzing || !video || !video.videoWidth) return;
  const max = Number.isFinite(video.duration) ? Math.max(0, video.duration - 0.02) : 0;
  try {
    video.currentTime = clamp(Number(t) || 0, 0, max || 0);
  } catch {
    /* ignore */
  }
}

function aggregateAnalysis(captured, duration, meta) {
  const sampled = captured.length;
  const framesOut = captured.map((fr) => ({
    t: fr.t,
    dataUrl: fr.dataUrl || '',
    face: !!fr.metrics,
    label: fr.metrics ? 'Face tracked' : 'No face',
    dominant: null,
    expName: null,
  }));
  const metricsFrames = captured.filter((fr) => fr.metrics);
  const earBase = medianOf(metricsFrames.map((fr) => fr.metrics.raw?.ear));
  const result = {
    duration,
    sampled,
    faces: metricsFrames.length,
    frames: framesOut,
    summary: null,
    dominant: null,
    expressionCounts: [],
    cancelled: !!meta?.cancelled,
    detectionFailures: meta?.detectionFailures || 0,
  };
  if (!metricsFrames.length) return result;

  const tracker = new FaceTracker();
  if (earBase && earBase > 0.15) tracker.setEarBaseline(earBase);
  const engine = new ExpressionEngine();
  try {
    engine.setBaseline(DEFAULT_BASELINE_EXPORT);
  } catch {
    engine.calibrating = false;
  }

  const tally = new Map();
  captured.forEach((fr, i) => {
    if (!fr.metrics) return;
    tracker.push(fr.metrics, fr.tsMs);
    let exp = null;
    try {
      exp = engine.update(fr.metrics);
    } catch {
      exp = null;
    }
    const out = framesOut[i];
    if (exp?.dominant) {
      out.expName = exp.dominant.name;
      out.dominant = exp.dominant.label;
      out.label = exp.dominant.label;
      tally.set(exp.dominant.label, (tally.get(exp.dominant.label) || 0) + 1);
    }
  });

  try {
    result.summary = tracker.summary(metricsFrames[metricsFrames.length - 1].tsMs);
  } catch {
    result.summary = null;
  }
  result.expressionCounts = [...tally.entries()].sort((a, b) => b[1] - a[1]);
  if (result.expressionCounts.length) {
    const [label, count] = result.expressionCounts[0];
    result.dominant = { label, count, share: count / metricsFrames.length };
  }
  return result;
}

async function runAnalysis() {
  const video = $('videoElement');
  if (!video) return;
  clearError($('videoError'));
  if (state.analyzing) return;
  if (state.source?.kind !== 'file') {
    if (state.source?.kind === 'youtube') {
      toast('YouTube embeds cannot be read frame-by-frame here — paste the transcript below to extract claims.', 'info');
    } else {
      toast('Load a local video file (MP4 / WebM / MOV) to analyze frames and facial movement.', 'error');
    }
    return;
  }
  if (video.readyState < 1 || !video.videoWidth || !Number.isFinite(video.duration) || video.duration <= 0) {
    showError($('videoError'), 'Video not ready', 'Wait for the video metadata to finish loading, then try again.');
    return;
  }
  stopTranscription();
  const dur = video.duration;
  const times = sampleTimestamps(dur);
  if (!times.length) {
    showError($('videoError'), 'Video too short', 'Load a clip longer than a fraction of a second.');
    return;
  }

  state.analyzing = true;
  state.cancelRequested = false;
  updateControls();
  setBadge($('videoBadge'), 'ANALYZING', 'warn');
  setChip($('videoAnalysisState'), 'Analyzing…', 'amber');
  setText('videoMeta', 'Sampling frames locally…');
  showLoading('Preparing video analysis', 'Loading the facial landmark model…', 0.05);

  let cancelled = false;
  let detectionFailures = 0;
  let seekFailures = 0;
  const captured = [];

  try {
    let landmarker = state.landmarker;
    if (!landmarker) {
      try {
        landmarker = await loadFaceLandmarker({
          onProgress: (label, p) => {
            updateLoading(label || 'Loading face landmark model…', 0.05 + clamp(Number(p) || 0, 0, 1) * 0.25);
          },
        });
      } catch (err) {
        throw new Error(
          `The facial landmark model could not be loaded (${describeDomError(err)}). Check that the MediaPipe assets are present under public/mediapipe and public/models, then reload.`,
        );
      }
      state.landmarker = landmarker;
    }
    if (!landmarker) throw new Error('The facial landmark model did not initialise.');

    const vw = video.videoWidth;
    const vh = video.videoHeight;
    const scale = Math.min(1, 480 / Math.max(1, vw));
    const cw = Math.max(64, Math.round(vw * scale));
    const ch = Math.max(48, Math.round(vh * scale));
    const canvas = document.createElement('canvas');
    canvas.width = cw;
    canvas.height = ch;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('Canvas 2D is not available in this browser.');
    const thumbCanvas = document.createElement('canvas');
    const tw = Math.min(180, cw);
    const th = Math.max(1, Math.round((ch * tw) / cw));
    thumbCanvas.width = tw;
    thumbCanvas.height = th;
    const tctx = thumbCanvas.getContext('2d');

    let lastTs = 0;
    try {
      video.pause();
    } catch {
      /* ignore */
    }

    for (let i = 0; i < times.length; i += 1) {
      if (state.cancelRequested) {
        cancelled = true;
        break;
      }
      const t = times[i];
      updateLoading(`Frame ${i + 1} of ${times.length} · ${t.toFixed(2)}s`, 0.32 + 0.62 * (i / times.length));
      // Let the loading overlay repaint and cancel clicks register between frames.
      await wait(0);
      try {
        await seekVideo(video, t);
      } catch {
        seekFailures += 1;
        continue;
      }
      if (state.cancelRequested) {
        cancelled = true;
        break;
      }
      try {
        ctx.drawImage(video, 0, 0, cw, ch);
      } catch {
        seekFailures += 1;
        continue;
      }
      let dataUrl = '';
      try {
        if (tctx) {
          tctx.drawImage(canvas, 0, 0, tw, th);
          dataUrl = thumbCanvas.toDataURL('image/jpeg', 0.68);
        }
      } catch {
        dataUrl = '';
      }
      let metrics = null;
      const tsMs = Math.max(lastTs + 30, Math.round(t * 1000) + 1);
      lastTs = tsMs;
      try {
        const landmarks = detectFaceLandmarks(landmarker, canvas, tsMs);
        if (landmarks) {
          try {
            metrics = computeFaceMetrics(landmarks, { aspect: cw / ch });
          } catch {
            metrics = null;
          }
        }
      } catch {
        detectionFailures += 1;
      }
      captured.push({ t, tsMs, dataUrl, metrics });
    }

    if (!captured.length) {
      if (!cancelled) {
        throw new Error(
          seekFailures
            ? 'The browser could not decode frames from this video. Try an MP4 with H.264 video, or a WebM file.'
            : 'No frames could be read from this video.',
        );
      }
      setChip($('videoAnalysisState'), 'Cancelled', 'amber');
      setBadge($('videoBadge'), 'SOURCE READY', 'ok');
      if (state.active) toast('Analysis cancelled.', 'info');
      return;
    }

    updateLoading('Summarising movement and expressions', 0.97);
    const analysis = aggregateAnalysis(captured, dur, { cancelled, detectionFailures });
    state.analysis = analysis;
    renderAnalysis(analysis);
    setBadge($('videoBadge'), cancelled ? 'STOPPED' : 'ANALYSED', cancelled ? 'idle' : 'ok');
    if (cancelled) {
      setChip($('videoAnalysisState'), 'Stopped (partial)', 'amber');
      if (state.active) toast('Analysis cancelled — partial results shown.', 'info');
    } else {
      setChip(
        $('videoAnalysisState'),
        analysis.faces ? 'Analyzed' : 'No face found',
        analysis.faces ? 'green' : 'amber',
      );
      if (analysis.faces) {
        if (state.active) {
          toast(`Frame analysis complete — ${analysis.sampled} frame${analysis.sampled === 1 ? '' : 's'} sampled, ${analysis.faces} with a detectable face.`, 'ok');
        }
      } else if (state.active) {
        toast('Frames were sampled, but no face was detected in them.', 'info');
      }
    }
    if (detectionFailures > 0 && !analysis.faces) {
      showError(
        $('videoError'),
        'Facial landmark analysis unavailable',
        'Frame thumbnails were captured, but the face landmark model could not process them in this browser. Movement and expression analysis could not run.',
      );
    }
  } catch (err) {
    console.error('[truthlab] video analysis failed', err);
    setBadge($('videoBadge'), 'ERROR', 'idle');
    setChip($('videoAnalysisState'), 'Analysis failed', 'red');
    showError($('videoError'), 'Video analysis failed', describeDomError(err));
    if (state.active) toast('Video analysis could not complete — see the error panel.', 'error');
  } finally {
    hideLoading();
    state.analyzing = false;
    state.cancelRequested = false;
    setText('videoMeta', '');
    try {
      video.pause();
      video.currentTime = 0;
    } catch {
      /* ignore */
    }
    updateControls();
    onTimeUpdate();
  }
}

/* ------------------------------------------------------------------ */
/* playback / transcript highlight                                     */
/* ------------------------------------------------------------------ */

function onTimeUpdate() {
  const transcript = state.transcript;
  const words = transcript?.words;
  if (!words || !words.length || !transcript.timed || state.source?.kind !== 'file') return;
  const video = $('videoElement');
  if (!video) return;
  let idx = -1;
  try {
    idx = activeWordIndex(words, Number.isFinite(video.currentTime) ? video.currentTime : 0);
  } catch {
    idx = -1;
  }
  if (idx === state.activeWordEl) return;
  const prev = state.wordEls[state.activeWordEl];
  if (prev) prev.classList.remove('is-active');
  state.activeWordEl = idx;
  const cur = state.wordEls[idx];
  if (!cur) return;
  cur.classList.add('is-active');
  // Keep the active word inside the transcript scroll box without scrolling the page.
  const box = $('transcriptText');
  if (!box) return;
  const boxRect = box.getBoundingClientRect();
  const elRect = cur.getBoundingClientRect();
  if (elRect.top < boxRect.top + 8) box.scrollTop += elRect.top - boxRect.top - 12;
  else if (elRect.bottom > boxRect.bottom - 8) box.scrollTop += elRect.bottom - boxRect.bottom + 12;
}

function onVideoMetadata() {
  const video = $('videoElement');
  if (state.source?.kind !== 'file' || !video) return;
  if (!video.videoWidth) return;
  const dur = video.duration;
  const size = video.videoWidth && video.videoHeight ? `${video.videoWidth}×${video.videoHeight} · ` : '';
  setText('videoFileMeta', `${state.source.name || 'Video'} · ${size}${Number.isFinite(dur) ? `${dur.toFixed(1)}s` : 'stream'}`);
  setText('videoMeta', '');
  setBadge($('videoBadge'), 'SOURCE READY', 'ok');
  const wasSample = state.pendingSample;
  state.pendingSample = false;
  updateControls();
  if (wasSample) {
    loadSampleTranscript().then(() => {
      if (state.source?.kind !== 'file' || state.analyzing) return;
      runAnalysis();
    });
  }
}

function onVideoError() {
  const video = $('videoElement');
  if (state.source?.kind !== 'file' || !video || state.analyzing) return;
  if (!video.error) return;
  setBadge($('videoBadge'), 'ERROR', 'idle');
  setChip($('videoAnalysisState'), 'Not analyzed', 'idle');
  showError($('videoError'), 'Video could not be loaded', explainVideoError(video));
  setText('videoMeta', '');
  updateControls();
}

async function loadSampleTranscript() {
  try {
    const res = await fetch(assetUrl('samples/sample-transcript.txt'), { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const raw = await res.text();
    if (!raw.trim()) throw new Error('empty sample transcript');
    const area = $('transcriptInput');
    if (area) area.value = raw.trim();
    const ok = applyTranscript(raw, { sourceLabel: 'bundled sample transcript (fictional demo)' });
    if (ok && state.active) toast('Bundled sample transcript loaded — extracting claims and analyzing frames.', 'info');
    return ok;
  } catch (err) {
    console.warn('[truthlab] sample transcript failed', err);
    toast('The bundled sample transcript could not be loaded — paste a transcript manually for claims extraction.', 'error');
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* module lifecycle                                                    */
/* ------------------------------------------------------------------ */

export function initVideoModule() {
  if (state.inited) return { activate: activateVideoModule, deactivate: deactivateVideoModule };
  state.inited = true;

  const canvas = $('videoCanvas');
  if (canvas) canvas.hidden = true;
  const ytFrame = $('videoYtFrame');
  if (ytFrame) {
    ytFrame.hidden = true;
    ytFrame.src = 'about:blank';
  }

  const claimsMeta = $('claimsMeta');
  const frameNote = $('videoFrameNote');
  state.initialClaimsMeta = (claimsMeta?.textContent || 'Flagged sentences appear here with suggested verification searches. They are candidates for checking, not confirmed falsehoods or truths.').trim();
  state.initialFrameNote = (frameNote?.textContent || 'Frames are sampled evenly across the clip (up to 24) and processed locally with the same landmark model as the Face Scanner.').trim();

  resetMetrics();
  renderTimeline(null);
  renderStrip(null);
  renderClaims(null);
  setText('claimsMeta', state.initialClaimsMeta);
  renderTranscriptEmpty();
  setText('videoFrameNote', state.initialFrameNote);
  updateTranscribeSupportNote();
  updateControls();

  // Source inputs
  $('videoFile')?.addEventListener('change', (event) => {
    const file = event.target?.files?.[0];
    if (file) loadFileSource(file);
    // Allow re-selecting the same file later.
    if (event.target) event.target.value = '';
  });
  $('videoSample')?.addEventListener('click', loadSampleClip);
  $('videoYtLoad')?.addEventListener('click', () => loadYouTubePreview($('videoYtUrl')?.value || ''));
  $('videoYtUrl')?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      loadYouTubePreview($('videoYtUrl')?.value || '');
    }
  });

  // Video element events
  const video = $('videoElement');
  video?.addEventListener('loadedmetadata', onVideoMetadata);
  video?.addEventListener('error', onVideoError);
  video?.addEventListener('timeupdate', onTimeUpdate);
  video?.addEventListener('seeked', onTimeUpdate);
  video?.addEventListener('emptied', () => {
    if (state.source?.kind === 'file' && !state.source?.sample) updateControls();
  });

  // Analysis controls
  $('videoAnalyze')?.addEventListener('click', () => {
    runAnalysis();
  });
  $('videoCancel')?.addEventListener('click', () => {
    if (!state.analyzing) return;
    state.cancelRequested = true;
    updateLoading('Cancelling…', 0.98);
  });

  // Transcription controls
  $('transcribeBtn')?.addEventListener('click', startTranscription);
  $('transcribeStop')?.addEventListener('click', () => {
    if (!state.recognizing || !state.recognition) return;
    setText('transcriptStatus', 'Finishing transcription…');
    try {
      state.recognition.stop();
    } catch {
      /* ignore */
    }
  });
  const tInput = $('transcriptInput');
  tInput?.addEventListener('input', () => {
    const tLoad = $('transcriptLoadBtn');
    if (tLoad) tLoad.disabled = state.analyzing || !tInput.value.trim();
  });
  $('transcriptLoadBtn')?.addEventListener('click', loadTranscriptFromInput);
  $('claimsRun')?.addEventListener('click', runClaimExtraction);
  $('claimsExport')?.addEventListener('click', exportClaims);

  $('transcriptDownloadTxt')?.addEventListener('click', () => {
    if (!state.transcript?.text) return;
    downloadText(`truthlab-transcript-${timestampSlug()}.txt`, `${state.transcript.text}\n`);
    toast('Transcript downloaded as .txt.', 'ok');
  });
  $('transcriptDownloadSrt')?.addEventListener('click', () => {
    if (!state.transcript?.timed) {
      toast('SRT subtitles need timed words — load a clip or timed captions first.', 'error');
      return;
    }
    const srt = buildSrtText();
    if (!srt) {
      toast('No timed caption segments could be built from this transcript.', 'error');
      return;
    }
    downloadText(`truthlab-captions-${timestampSlug()}.srt`, srt, 'application/x-subrip;charset=utf-8');
    toast('Captions downloaded as .srt.', 'ok');
  });

  // Word click -> seek video to that word.
  $('transcriptText')?.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target.closest('.w.is-timed') : null;
    if (!target) return;
    const idx = Number(target.dataset.i);
    const word = state.transcript?.words?.[idx];
    if (word && word.start !== null && word.start !== undefined) previewSeek(word.start);
  });

  return { activate: activateVideoModule, deactivate: deactivateVideoModule };
}

export function activateVideoModule() {
  state.active = true;
  if (!state.inited) return;
  updateControls();
  if (state.source) setStatus('VIDEO LAB · READY', 'idle');
  else setStatus('SYSTEM STANDBY · LOCAL ONLY', 'idle');
  onTimeUpdate();
}

export function deactivateVideoModule() {
  state.active = false;
  state.cancelRequested = true;
  stopTranscription();
  hideLoading();
  try {
    $('videoElement')?.pause();
  } catch {
    /* ignore */
  }
}
