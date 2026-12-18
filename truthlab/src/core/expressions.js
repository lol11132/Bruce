// 0X_DENS TruthLab — expression analysis from facial landmarks.
// Produces descriptive, probabilistic observations of the visible expression.
// It deliberately does NOT output "truthfulness", "deception" or "lie" scores:
// facial movement alone cannot establish what a person believes or intends.

import { DEFAULT_BASELINE_EXPORT, baselineFromMetrics } from './faceMetrics.js';

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

const DEFAULTS = DEFAULT_BASELINE_EXPORT;

const EXPRESSIONS = {
  neutral: { label: 'Neutral / resting', hint: 'Relaxed face, low muscle activation on the visible features' },
  smiling: { label: 'Smiling', hint: 'Mouth corners raised relative to the neutral baseline' },
  surprised: { label: 'Surprised', hint: 'Eyebrows raised, eyes widened and jaw open' },
  speaking: { label: 'Mouth open / speaking', hint: 'Jaw open without a strong smile signal' },
  concentrated: { label: 'Brow-furrowed / concentrated', hint: 'Inner brows drawn down, mouth closed' },
  concerned: { label: 'Inner-brow raised / concerned', hint: 'Inner eyebrows lifted relative to outer brows' },
  squinting: { label: 'Eyes narrowed / squinting', hint: 'Eye aperture well below the neutral baseline' },
  blinking: { label: 'Blinking', hint: 'Eyes closed for a blink' },
};

export const EXPRESSION_LABELS = EXPRESSIONS;

/** Derive 0..1 pseudo-blendshape activations from landmark ratios + neutral baseline. */
export function deriveBlendshapes(m, baseline = DEFAULTS) {
  const b = { ...DEFAULTS, ...(baseline || {}) };
  const r = m.raw;
  const earRatio = r.ear / (b.ear || 0.3);

  const jawOpen = clamp((r.jawOpen - Math.max(b.jawOpen, 0.0)) / 0.2, 0, 1);
  // Smile: corners lifted above their neutral offset (in mouth-width units).
  const liftDelta = r.cornerLift - b.cornerLift;
  const smile = clamp(liftDelta / 0.1, 0, 1);
  const frown = clamp(-liftDelta / 0.09 - 0.15, 0, 1);
  const browDelta = ((r.browL - b.browL) + (r.browR - b.browR)) / 2;
  const browRaise = clamp(browDelta / 0.028, 0, 1);
  const browTiltDelta = r.browTilt - b.browTilt;
  const browInnerRaise = clamp(browTiltDelta / 0.022, 0, 1); // inner ends up → concern/uncertainty
  const browFurrow = clamp(-browTiltDelta / 0.018 - 0.1, 0, 1); // inner ends down → concentration/effort
  const eyeWide = clamp((earRatio - 1.16) / 0.45, 0, 1);
  const eyeNarrow = clamp((1 - earRatio) / 0.32 - 0.1, 0, 1);
  const blink = clamp((0.62 - earRatio) / 0.35, 0, 1);
  const mouthStretch = clamp((r.mouthWidthRatio - b.mouthWidthRatio) / 0.14, 0, 1);

  return {
    jawOpen: Number(jawOpen.toFixed(3)),
    mouthSmile: Number(smile.toFixed(3)),
    mouthFrown: Number(frown.toFixed(3)),
    mouthStretch: Number(mouthStretch.toFixed(3)),
    browRaise: Number(browRaise.toFixed(3)),
    browInnerRaise: Number(browInnerRaise.toFixed(3)),
    browFurrow: Number(browFurrow.toFixed(3)),
    eyeWide: Number(eyeWide.toFixed(3)),
    eyeNarrow: Number(eyeNarrow.toFixed(3)),
    eyeBlink: Number(blink.toFixed(3)),
    earRatio: Number(earRatio.toFixed(3)),
  };
}

/** Score every candidate expression from the blendshapes. */
export function scoreExpressions(bs) {
  const s = {};
  s.blinking = bs.eyeBlink;
  s.smiling = 1.0 * bs.mouthSmile + 0.15 * bs.mouthStretch;
  s.surprised = 0.42 * bs.browRaise + 0.3 * bs.jawOpen + 0.28 * bs.eyeWide;
  s.speaking = 0.85 * bs.jawOpen * (1 - 0.7 * bs.mouthSmile);
  s.concentrated = 0.6 * bs.browFurrow + 0.35 * bs.eyeNarrow + 0.12 * (1 - bs.jawOpen);
  s.concerned = 0.62 * bs.browInnerRaise + 0.38 * bs.mouthFrown;
  s.squinting = bs.eyeNarrow * (1 - 0.5 * bs.mouthSmile);
  // Neutral: high when nothing else fires.
  const maxOther = Math.max(
    s.smiling,
    s.surprised,
    s.speaking,
    s.concentrated,
    s.concerned,
    s.squinting,
    bs.eyeBlink,
  );
  s.neutral = clamp(1 - maxOther * 1.25, 0, 1);
  const out = Object.entries(s).map(([name, score]) => ({
    name,
    label: EXPRESSIONS[name].label,
    score: Number(clamp(score, 0, 1).toFixed(3)),
  }));
  out.sort((a, b) => b.score - a.score);
  return out;
}

/** Stateful expression analyser with online neutral calibration. */
export class ExpressionEngine {
  constructor() {
    this.reset();
  }

  reset() {
    this.baseline = null;
    this.calibrating = true;
    this.calSamples = [];
    this.calTarget = 24;
    this.frames = 0;
  }

  /** Force a fixed baseline (e.g. imported from a previous calibration). */
  setBaseline(b) {
    this.baseline = { ...DEFAULTS, ...(b || {}) };
    this.calibrating = false;
  }

  /** Feed metrics while calibrating; returns true once the baseline is locked. */
  observeForCalibration(m) {
    if (!this.calibrating || !m) return false;
    this.calSamples.push(m);
    if (this.calSamples.length >= this.calTarget) {
      const b = baselineFromMetrics(this.calSamples);
      this.baseline = { ...DEFAULTS, ...(b || {}) };
      this.calibrating = false;
      return true;
    }
    return false;
  }

  calibrationProgress() {
    return this.calibrating ? clamp(this.calSamples.length / this.calTarget, 0, 1) : 1;
  }

  getBaseline() {
    return this.baseline ? { ...this.baseline } : null;
  }

  /** @returns {{blendshapes:object, dominant:{name,label,score,hint}, second:{name,label,score}|null, scores:Array, confidence:number}} */
  update(m) {
    const baseline = this.baseline || DEFAULTS;
    const bs = deriveBlendshapes(m, baseline);
    const scores = scoreExpressions(bs);
    const dominant = scores[0];
    const second = scores[1] || null;
    const margin = dominant.score - (second ? second.score : 0);
    const confidence = clamp(0.35 + margin * 1.6 + Math.min(0.3, dominant.score * 0.3), 0, 1);
    this.frames += 1;
    return {
      blendshapes: bs,
      scores,
      dominant: {
        name: dominant.name,
        label: dominant.label,
        score: dominant.score,
        hint: EXPRESSIONS[dominant.name].hint,
      },
      second: second && second.score > 0.2 ? { name: second.name, label: second.label, score: second.score } : null,
      confidence: Number(confidence.toFixed(3)),
    };
  }
}

/** Plain-language observation sentences built from live signals (never deception claims). */
export function buildObservations({ expression, tracker, tracked, fps }) {
  const out = [];
  if (!tracked) {
    out.push('No face locked in frame — ask the person to face the camera in even lighting.');
    return out;
  }
  if (expression) {
    const d = expression.dominant;
    const conf = Math.round(expression.confidence * 100);
    out.push(`Visible expression: ${d.label} (~${conf}% pattern match, descriptive only). ${d.hint}.`);
    if (expression.second) {
      out.push(
        `Secondary signal: ${expression.second.label} (~${Math.round(expression.second.score * 100)}%) often overlaps with the dominant pattern.`,
      );
    }
    const b = expression.blendshapes;
    if (b.mouthSmile > 0.45) out.push('Mouth corners are raised compared with the calibrated neutral face.');
    if (b.jawOpen > 0.45) out.push('Jaw is open — consistent with speech or an open-mouth expression.');
    if (b.browRaise > 0.45) out.push('Eyebrows are lifted above the neutral baseline.');
    if (b.browInnerRaise > 0.4) out.push('Inner brows are lifted relative to outer brows (a common concern/focus cue).');
    if (b.browFurrow > 0.45) out.push('Inner brows are drawn down — a brow-furrow / concentration pattern.');
    if (b.eyeWide > 0.5) out.push('Eye aperture is wider than baseline.');
  }
  if (tracker && tracker.rotationRange) {
    const yaw = Math.round(tracker.rotationRange.yaw);
    const pitch = Math.round(tracker.rotationRange.pitch);
    const roll = Math.round(tracker.rotationRange.roll);
    out.push(
      `Head movement so far: yaw range ${yaw}°, pitch range ${pitch}°, roll range ${roll}° (total rotation ${Math.round(tracker.rotationTotal)}°).`,
    );
    out.push(
      `Position travel: ${tracker.pathLength.toFixed(1)} face-widths over ${tracker.spanSeconds.toFixed(0)}s, peak ${tracker.peakSpeed.toFixed(1)} face-widths/s.`,
    );
  }
  if (tracker) {
    if (tracker.blinksPerMinute !== null && tracker.spanSeconds >= 4) {
      out.push(`Blink events: ${tracker.blinks} in the last 10s ≈ ${Math.round(tracker.blinksPerMinute)}/min.`);
    } else if (tracker.blinks > 0) {
      out.push(`Blink events detected: ${tracker.blinks} in the last 10s.`);
    }
    if (tracker.jitter > 2.2) {
      out.push('High-frequency micro-movement (jitter index elevated) — could be lighting flicker, camera shake or real movement.');
    }
  }
  if (Number.isFinite(fps) && fps > 0) out.push(`Live landmark tracking at ~${fps.toFixed(1)} fps.`);
  return out;
}

export const OBSERVATION_DISCLAIMER = {
  title: 'What this module does and does not do',
  body:
    'TruthLab measures visible geometry: landmark positions, eye aperture, mouth-corner lift, brow height, head pose and movement over time. Those measurements are compared with the person’s own neutral baseline. Expressions vary enormously between people and contexts, so this output describes patterns — it is not evidence of deception, anxiety, guilt or truthfulness, and it cannot detect lies.',
};
