// 0X_DENS TruthLab — core unit tests (run with: npm test / node --test tests/).
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  formatTime,
  normalizeTranscript,
  parseTimecodedText,
  distributeWordTimings,
  activeWordIndex,
  buildCaptionSegments,
} from '../src/core/transcript.js';
import { extractClaims, CLAIM_DISCLAIMER, CLAIM_CATEGORY_LABELS } from '../src/core/claims.js';
import { DiceStats, FACES, FAIR, chiSquareSurvival, formatP } from '../src/core/diceStats.js';
import { analyzeDiceFrame } from '../src/core/diceVision.js';
import { computeFaceMetrics, FaceTracker } from '../src/core/faceMetrics.js';

/* ------------------------------ transcript ------------------------------ */

test('formatTime renders clip timestamps', () => {
  assert.equal(formatTime(0), '0:00');
  assert.equal(formatTime(75), '1:15');
  assert.equal(formatTime(3661), '1:01:01');
});

test('normalizeTranscript parses timed SRT captions', () => {
  const srt = [
    '1',
    '00:00:01,000 --> 00:00:03,500',
    'Hello brave new world',
    '',
    '2',
    '00:00:04,000 --> 00:00:06,000',
    'This is a simple test',
    '',
  ].join('\n');
  const result = normalizeTranscript(srt);
  assert.equal(result.timed, true);
  assert.deepEqual(
    result.words.map((w) => w.text),
    ['Hello', 'brave', 'new', 'world', 'This', 'is', 'a', 'simple', 'test'],
  );
  assert.equal(result.words[0].start, 1);
  assert.ok(result.words[0].duration > 0);
  assert.ok(result.words[result.words.length - 1].start >= 4);
  // Timings never go backwards.
  for (let i = 1; i < result.words.length; i += 1) {
    assert.ok(result.words[i].start >= result.words[i - 1].start);
  }
});

test('normalizeTranscript collapses plain text and leaves it untimed', () => {
  const result = normalizeTranscript('  Hello   world \n again ');
  assert.equal(result.text, 'Hello world again');
  assert.equal(result.timed, false);
  assert.equal(result.words.length, 3);
  assert.equal(result.words[0].start, null);
});

test('parseTimecodedText handles timecoded plain lines as word cues', () => {
  const parsed = parseTimecodedText('00:00.000 Intro line\n00:02.000 Second line');
  assert.ok(Array.isArray(parsed) && parsed.length === 4);
  assert.deepEqual(parsed.map((w) => w.text), ['Intro', 'line', 'Second', 'line']);
  assert.equal(parsed[0].start, 0);
  assert.ok(parsed[0].duration >= 0.9, 'first cue should span until the next timestamp');
  assert.equal(parsed[2].start, 2);
  for (let i = 1; i < parsed.length; i += 1) {
    assert.ok(parsed[i].start >= parsed[i - 1].start, 'word starts must be monotonic');
    assert.ok(parsed[i].duration > 0);
  }
  const normalized = normalizeTranscript('00:00.000 Intro line\n00:02.000 Second line');
  assert.equal(normalized.timed, true);
  assert.equal(normalized.text, 'Intro line Second line');
});

test('distributeWordTimings spreads untimed words evenly over the clip', () => {
  const words = ['a', 'b', 'c', 'd'].map((text) => ({ text, start: null, duration: null }));
  const timed = distributeWordTimings(words, 8);
  assert.deepEqual(timed.map((w) => w.start), [0, 2, 4, 6]);
  assert.ok(timed.every((w) => w.duration === 2));
});

test('activeWordIndex locates the current word', () => {
  const timed = distributeWordTimings(
    ['a', 'b', 'c', 'd'].map((text) => ({ text, start: null, duration: null })),
    8,
  );
  assert.equal(activeWordIndex(timed, -1), -1);
  assert.equal(activeWordIndex(timed, 0.5), 0);
  assert.equal(activeWordIndex(timed, 2.5), 1);
  assert.equal(activeWordIndex(timed, 7.5), 3);
  assert.equal(activeWordIndex(timed, 100), -1);
});

test('buildCaptionSegments respects duration limits and keeps words', () => {
  const timed = distributeWordTimings(
    ['one', 'two', 'three', 'four', 'five', 'six'].map((text) => ({ text, start: null, duration: null })),
    12,
  );
  const segs = buildCaptionSegments(timed, { maxChars: 12, maxDur: 3 });
  assert.ok(segs.length >= 2, 'long transcript should be split into multiple segments');
  assert.equal(segs.map((s) => s.text).join(' '), 'one two three four five six');
  segs.forEach((s) => {
    assert.ok(s.end > s.start, 'segment end must be after start');
    assert.ok(s.end - s.start <= 3.0001 || s.text.split(' ').length === 1);
  });
});

/* ------------------------------- claims -------------------------------- */

test('extractClaims flags check-worthy sentences and returns the documented shape', () => {
  const demo = [
    'Good evening. My name is Alex Morgan and I work at the city research office.',
    'Last year our lab tested forty water samples and found that the new filter reduced microplastic particles by eighty percent.',
    'The filter is completely safe for everyone and it is the best solution on the market.',
    'Thank you for listening.',
  ].join(' ');
  const result = extractClaims(demo, { maxClaims: 12 });
  assert.ok(Array.isArray(result.claims));
  assert.ok(result.claims.length >= 1, 'should flag at least one assertion');
  assert.ok(result.claims.some((c) => /percent|safe|best|forty/i.test(c.text)));
  assert.ok(result.sentenceCount >= 3);
  assert.ok(result.wordCount >= 30);
  for (const c of result.claims) {
    assert.ok(c.id, 'claim should carry an id');
    assert.ok(c.text && c.text.length > 0);
    assert.ok(c.category in CLAIM_CATEGORY_LABELS, `unknown category: ${c.category}`);
    assert.ok(Array.isArray(c.reasons) && c.reasons.length > 0, 'claim should explain why it was flagged');
    assert.ok(Number.isFinite(c.score));
  }
  assert.ok(result.claims.length <= 12);
});

test('extractClaims returns no claims for empty or trivial text', () => {
  assert.deepEqual(extractClaims('').claims, []);
  assert.equal(CLAIM_DISCLAIMER.length > 10, true);
});

/* ------------------------------ dice stats ----------------------------- */

test('DiceStats tracks counts, smoothed posterior and fair baseline', () => {
  const stats = new DiceStats();
  assert.equal(stats.total, 0);
  assert.equal(stats.add(0), false);
  assert.equal(stats.add(7), false);
  assert.equal(stats.add(3), true);
  assert.equal(stats.total, 1);
  assert.ok(Math.abs(stats.posterior().reduce((a, b) => a + b, 0) - 1) < 1e-9);
  assert.deepEqual(stats.theoretical(), FACES.map(() => FAIR));
  assert.equal(stats.remove(3), true);
  assert.equal(stats.remove(3), false);
});

test('DiceStats forecast and chi-square verdict respond to skewed data', () => {
  const stats = new DiceStats();
  for (let i = 0; i < 30; i += 1) stats.add(6);
  assert.equal(stats.total, 30);
  const forecast = stats.forecast();
  assert.equal(forecast.value, 6);
  assert.ok(forecast.probability > FAIR && forecast.probability < 1);
  assert.ok(Number.isFinite(stats.chiSquare()) && stats.chiSquare() > 30);
  const p = stats.pValue();
  assert.ok(p >= 0 && p <= 1);
  assert.ok(p < 0.01, '31 rolls overwhelmingly on one face is unlikely under a fair die');
  assert.equal(stats.verdict().level, 'unusual');
  assert.equal(chiSquareSurvival(0, 5), 1);
  assert.equal(formatP(0.00001), '< 0.0001');
  stats.reset();
  assert.equal(stats.total, 0);
});

/* ------------------------------ dice vision ---------------------------- */

function makeFrame(w, h, rgb) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i += 1) {
    data[i * 4] = rgb[0];
    data[i * 4 + 1] = rgb[1];
    data[i * 4 + 2] = rgb[2];
    data[i * 4 + 3] = 255;
  }
  return data;
}

function paintRect(data, w, x0, y0, x1, y1, rgb) {
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const o = (y * w + x) * 4;
      data[o] = rgb[0];
      data[o + 1] = rgb[1];
      data[o + 2] = rgb[2];
      data[o + 3] = 255;
    }
  }
}

test('analyzeDiceFrame reports low-light frames cleanly instead of guessing', () => {
  const frame = makeFrame(160, 120, [0, 0, 0]);
  const result = analyzeDiceFrame(frame, 160, 120);
  assert.equal(result.value, 0);
  assert.ok(!result.die, 'no die should be claimed on a black frame');
  assert.ok(typeof result.reason === 'string' && result.reason.length > 0);
  assert.equal(result.die ?? null, null);
});

test('analyzeDiceFrame does not claim a die on an empty bright surface', () => {
  const frame = makeFrame(160, 120, [215, 215, 212]);
  const result = analyzeDiceFrame(frame, 160, 120);
  assert.ok(!result.die, 'a featureless surface must not produce a die');
  assert.equal(result.value, 0);
});

test('analyzeDiceFrame recognises a synthetic 3-pip die from pixels', () => {
  const W = 240;
  const H = 180;
  const img = makeFrame(W, H, [42, 48, 60]);
  // Light square die body centred in the frame.
  paintRect(img, W, 72, 42, 168, 138, [232, 230, 224]);
  // Three dark pips on the main diagonal (a valid "3" layout).
  const pip = (cx, cy, r) => paintRect(img, W, cx - r, cy - r, cx + r, cy + r, [22, 24, 30]);
  pip(96, 66, 8);
  pip(120, 90, 8);
  pip(144, 114, 8);

  const result = analyzeDiceFrame(img, W, H);
  assert.ok(result.die, `die should be detected (quality=${result.quality}, reason=${result.reason})`);
  assert.equal(result.value, 3, `expected 3 pips, got ${result.value} (${result.reason})`);
  assert.ok(result.confidence > 0.25, `confidence too low: ${result.confidence}`);
  assert.ok(result.die.nx > 0.35 && result.die.nx < 0.65, `die centre x should be near 0.5, got ${result.die.nx}`);
  assert.ok(result.die.ny > 0.35 && result.die.ny < 0.65, `die centre y should be near 0.5, got ${result.die.ny}`);
  assert.ok(result.die.ns > 0.35, `normalised die size should be substantial, got ${result.die.ns}`);
  assert.equal(typeof result.quality, 'string');
});

/* ------------------------------ face metrics --------------------------- */

function fakeFace(dx = 0, dy = 0) {
  const pts = [];
  for (let i = 0; i < 478; i += 1) {
    const a = (i / 478) * Math.PI * 2;
    pts.push({ x: 0.5 + dx + 0.2 * Math.cos(a), y: 0.5 + dy + 0.28 * Math.sin(a), z: 0 });
  }
  return pts;
}

test('computeFaceMetrics returns finite measurements for a synthetic landmark cloud', () => {
  const m = computeFaceMetrics(fakeFace(), { aspect: 1 });
  assert.ok(m && typeof m === 'object');
  assert.ok(m.raw && Number.isFinite(m.raw.ear), 'eye aspect ratio should be finite');
  assert.ok(m.box && m.box.w > 0.1 && m.box.h > 0.1, 'face box should have positive size');
  assert.ok(m.pose, 'pose should be present');
  for (const key of ['yaw', 'pitch', 'roll']) {
    assert.ok(Number.isFinite(m.pose[key]), `pose.${key} should be finite`);
  }
});

test('FaceTracker accumulates path length when the face moves', () => {
  const tracker = new FaceTracker();
  if (typeof tracker.setEarBaseline === 'function') tracker.setEarBaseline(0.3);
  for (let i = 0; i < 6; i += 1) {
    const m = computeFaceMetrics(fakeFace(i * 0.02, i * 0.004), { aspect: 1 });
    tracker.push(m, i * 100);
  }
  const summary = tracker.summary(500);
  assert.ok(summary && typeof summary === 'object');
  assert.ok(Number.isFinite(summary.pathLength) && summary.pathLength > 0, 'path length should grow with movement');
  assert.ok(Number.isFinite(summary.displacement));
  assert.ok(Number.isFinite(summary.peakSpeed));
  assert.ok(Number.isFinite(summary.rotationTotal));
  assert.ok(summary.rotationRange && Number.isFinite(summary.rotationRange.yaw));
});
