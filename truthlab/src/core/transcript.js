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
  const blocks = [];
  let block = null;

  const finalize = (nextStart) => {
    if (!block) return;
    let end = block.end;
    if (!(end > block.start)) {
      // Single-timestamp blocks run until the next cue begins (or an estimate).
      if (Number.isFinite(nextStart) && nextStart > block.start) {
        end = nextStart;
      } else {
        const wordCount = block.lines.join(' ').split(/\s+/).filter(Boolean).length;
        end = block.start + Math.max(0.8, Math.min(8, wordCount * 0.35));
      }
    }
    blocks.push({ start: block.start, end, lines: block.lines });
    block = null;
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      finalize(NaN); // blank line terminates a cue block
      continue;
    }
    if (/^WEBVTT\b/.test(line) || /^NOTE\b/.test(line)) continue;
    if (/^\d+$/.test(line) && line.length <= 5) continue; // SRT cue index / WebVTT cue id
    const times = [...line.matchAll(TS_RE)];
    if (times.length) {
      const first = times[0];
      const start = toSeconds(first[1], first[2], first[3]);
      finalize(start);
      let end = NaN;
      if (times.length > 1) {
        const second = times[times.length - 1];
        end = toSeconds(second[1], second[2], second[3]);
      }
      block = { start, end, lines: [] };
      // Single-timestamp lines ("00:01.500  hello") carry their text after the timestamp.
      // Arrow lines put cue settings (align/position) there, so ignore that tail.
      if (times.length === 1) {
        const tail = line.slice(first.index + first[0].length).trim();
        if (tail) block.lines.push(tail);
      }
      continue;
    }
    if (block) block.lines.push(line);
  }
  finalize(NaN);
  if (!blocks.length) return null;

  const cues = [];
  for (const b of blocks) {
    const clean = b.lines
      .join(' ')
      .replace(/<[^>]+>/g, ' ') // <v Speaker>, <00:00:01.000> tags
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/\s+/g, ' ')
      .trim();
    if (!clean) continue;
    const words = clean.split(' ');
    const perWord = Math.max(0.05, b.end - b.start) / words.length;
    words.forEach((w, i) => {
      cues.push({
        text: w,
        start: Number((b.start + i * perWord).toFixed(2)),
        duration: Number(Math.max(0.05, perWord).toFixed(2)),
        conf: null,
      });
    });
  }
  return cues.length ? cues : null;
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
    const wEnd = w.start + (w.duration ?? 0.4);
    if (textLen + w.text.length > maxChars || wEnd - cur.start > maxDur) {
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
