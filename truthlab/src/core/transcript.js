// 0X_DENS TruthLab — transcript helpers: WebVTT/SRT cue parsing + time formatting.

const TS_RE = /(?:(\d{1,3}):)?(\d{1,2}):(\d{2})[.,](\d{3})/g;

export function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '--:--';
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
}

function toSeconds(h, m, s) {
  return (h ? Number(h) * 3600 : 0) + Number(m) * 60 + Number(s);
}

/**
 * Parse subtitle-style timecoded text (YouTube WebVTT/SRT style or "00:12  word" lines)
 * into word cues: [{text, start, duration, conf}].
 * Returns null when the text has no timing information.
 */
export function parseTimecodedText(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const lines = raw.replace(/\r\n?/g, '\n').split('\n');
  const cues = [];
  let current = null; // {start,end}
  const flush = () => {
    current = null;
  };
  for (let rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line === 'WEBVTT' || /^NOTE\b/.test(line) || /^\d+$/.test(line) && line.length <= 4 && !cues.length && false) {
      continue;
    }
    const times = [...line.matchAll(TS_RE)];
    if (times.length) {
      const first = times[0];
      const start = toSeconds(first[1], first[2], first[3]);
      let end = start;
      if (times.length > 1) {
        const second = times[times.length - 1];
        end = toSeconds(second[1], second[2], second[3]);
      }
      flush();
      current = { start, end: Math.max(end, start + 0.05) };
      // A cue line may carry trailing text after the timing block ("00:01.000  hello").
      const tail = line.slice(first.index + first[0].length).replace(TS_RE, '').replace(/-->/g, ' ').trim();
      if (tail) pushCueText(tail, current, cues);
      continue;
    }
    if (current) pushCueText(line, current, cues);
  }
  if (!cues.length) return null;
  // Normalize cue timings when end times were missing.
  let lastStart = 0;
  for (let i = 0; i < cues.length; i += 1) {
    const c = cues[i];
    if (!(c.end > c.start)) {
      c.end = cues[i + 1] ? Math.min(cues[i + 1].start, c.start + 3) : c.start + 1.2;
      if (!(c.end > c.start)) c.end = c.start + 0.8;
    }
    lastStart = c.start;
  }
  return cues.map((c) => ({
    text: c.text,
    start: Number(c.start.toFixed(2)),
    duration: Number(Math.max(0.05, c.end - c.start).toFixed(2)),
    conf: null,
  }));
}

function pushCueText(text, cue, cues) {
  const clean = text
    .replace(/<[^>]+>/g, ' ') // <v Speaker>, <00:00:01.000> tags
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return;
  // split a timestamp-less word-level block ("00:01.500  hello" handled above).
  const words = clean.split(' ');
  const perWord = (cue.end - cue.start) / Math.max(1, words.length);
  for (const w of words) {
    const rel = cue.cues ?? 0;
    cues.push({
      text: w,
      start: cue.start + (cue._wordIndex ?? 0) * perWord,
      end: cue.start + ((cue._wordIndex ?? 0) + 1) * perWord,
    });
    cue._wordIndex = (cue._wordIndex ?? 0) + 1;
  }
}

/**
 * Normalise a transcript into: { text, words: [{text,start,duration}], timed: boolean }.
 * `words` entries can be plain objects for transcript parts without timing.
 */
export function normalizeTranscript(raw, parts = null) {
  if (Array.isArray(parts) && parts.length) {
    const words = [];
    for (const part of parts) {
      for (const w of part.words || []) {
        const text = w.text ?? w.word ?? '';
        if (!text) continue;
        words.push({
          text,
          start: Number.isFinite(w.start) ? w.start : null,
          duration: Number.isFinite(w.duration) ? w.duration : Number.isFinite(w.duration_ms) ? w.duration_ms / 1000 : null,
          conf: w.conf ?? null,
        });
      }
      if (!part.words && part.text) {
        words.push({ text: part.text, start: null, duration: null, conf: null });
      }
    }
    const text = words.map((w) => w.text).join(' ').replace(/\s+([,.!?;:])/g, '$1').replace(/\s+/g, ' ').trim();
    const timed = words.some((w) => w.start !== null);
    return { text, words, timed };
  }
  if (!raw) return { text: '', words: [], timed: false };
  const cues = parseTimecodedText(raw);
  if (cues) {
    const text = cues.map((c) => c.text).join(' ').replace(/\s+([,.!?;:])/g, '$1').replace(/\s+/g, ' ').trim();
    return { text, words: cues, timed: true };
  }
  const text = String(raw).replace(/\s+/g, ' ').trim();
  const words = text ? text.split(' ').map((w) => ({ text: w, start: null, duration: null, conf: null })) : [];
  return { text, words, timed: false };
}

/** Estimate word timings by distributing words across a known clip duration. */
export function distributeWordTimings(words, durationSec) {
  const n = words.length;
  if (!n || !(durationSec > 0)) return words;
  const each = durationSec / n;
  return words.map((w, i) => ({
    ...w,
    start: w.start === null || w.start === undefined ? i * each : w.start,
    duration: w.duration ?? each,
  }));
}

/** Locate the active word index at time `t` (binary search on start times). */
export function activeWordIndex(words, t) {
  if (!words || !words.length) return -1;
  let lo = 0;
  let hi = words.length - 1;
  let idx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const w = words[mid];
    if (w.start === null || w.start === undefined) return -1;
    if (w.start <= t) {
      idx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (idx >= 0) {
    const w = words[idx];
    const end = w.start + (w.duration ?? 0.4);
    if (t > end + 0.6) return -1;
  }
  return idx;
}

/** Group timed words into ~`chars`-sized caption segments. */
export function buildCaptionSegments(words, { maxChars = 90, maxDur = 5 } = {}) {
  const segments = [];
  let cur = null;
  for (const w of words || []) {
    if (w.start === null || w.start === undefined) continue;
    if (!cur) {
      cur = { start: w.start, end: w.start + (w.duration ?? 0.4), words: [w] };
      continue;
    }
    const textLen = cur.words.reduce((s, x) => s + x.text.length + 1, 0);
    if (textLen + w.text.length > maxChars || w.start - cur.start > maxDur) {
      segments.push(cur);
      cur = { start: w.start, end: w.start + (w.duration ?? 0.4), words: [w] };
    } else {
      cur.words.push(w);
      cur.end = Math.max(cur.end, w.start + (w.duration ?? 0.4));
    }
  }
  if (cur) segments.push(cur);
  return segments.map((s) => ({
    start: s.start,
    end: s.end,
    text: s.words.map((w) => w.text).join(' ').replace(/\s+([,.!?;:])/g, '$1'),
  }));
}
