// 0X_DENS TruthLab — geometric facial metrics + motion tracking.
// Consumes MediaPipe FaceMesh / FaceLandmarker landmarks (478 points, normalised 0..1)
// and produces resolution-independent, aspect-corrected measurements.
// Pure math: no DOM, no model dependency, unit-testable in Node.

export const LM = {
  noseTip: 1,
  foreheadTop: 10,
  chin: 152,
  leftFace: 234,
  rightFace: 454,
  mouthLeft: 61,
  mouthRight: 291,
  lipTopOuter: 0,
  lipTopInner: 13,
  lipBottomInner: 14,
  lipBottomOuter: 17,
  leftEye: { cornerL: 33, cornerR: 133, top: 159, bottom: 145, top2: 158, bottom2: 153, ring: [33, 160, 158, 133, 153, 144] },
  rightEye: { cornerL: 362, cornerR: 263, top: 386, bottom: 374, top2: 385, bottom2: 380, ring: [362, 385, 387, 263, 373, 374] },
  leftBrow: [70, 63, 105, 66, 107],
  rightBrow: [300, 293, 334, 296, 336],
  leftBrowOuter: 70,
  leftBrowInner: 107,
  rightBrowOuter: 300,
  rightBrowInner: 336,
  leftEyeRef: [33, 133, 159, 145],
  rightEyeRef: [362, 263, 386, 374],
};

const DEG = 180 / Math.PI;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

function d(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** Convert normalised landmarks to aspect-corrected units (face-height ≈ 1 scale). */
export function toAspectSpace(landmarks, aspect = 1) {
  const pts = new Array(landmarks.length);
  for (let i = 0; i < landmarks.length; i += 1) {
    const p = landmarks[i];
    pts[i] = { x: p.x * aspect, y: p.y, z: (p.z || 0) * aspect };
  }
  return pts;
}

/** Eye Aspect Ratio (Soukupová & Čech) from a 6-point eye ring or corner/vertical indices. */
export function eyeAspectRatio(pts, eye) {
  const horiz = d(pts[eye.cornerL], pts[eye.cornerR]);
  if (horiz < 1e-6) return 0;
  const v1 = d(pts[eye.top], pts[eye.bottom]);
  const v2 = d(pts[eye.top2], pts[eye.bottom2]);
  return (v1 + v2) / (2 * horiz);
}

/**
 * Raw facial measurements for one landmark frame.
 * @param {Array<{x:number,y:number,z?:number}>} landmarks normalised coords
 * @param {{aspect?:number}} [options] aspect = frameWidth / frameHeight
 */
export function computeFaceMetrics(landmarks, options = {}) {
  if (!landmarks || landmarks.length < 468) return null;
  const aspect = options.aspect && options.aspect > 0 ? options.aspect : 1;
  const p = toAspectSpace(landmarks, aspect);

  // Bounding box over the mesh (in aspect units, then normalised back to 0..1 of frame).
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const count = Math.min(landmarks.length, 468);
  for (let i = 0; i < count; i += 1) {
    const lx = landmarks[i].x;
    const ly = landmarks[i].y;
    if (lx < minX) minX = lx;
    if (lx > maxX) maxX = lx;
    if (ly < minY) minY = ly;
    if (ly > maxY) maxY = ly;
  }
  const box = {
    x: minX,
    y: minY,
    w: maxX - minX,
    h: maxY - minY,
    cx: (minX + maxX) / 2,
    cy: (minY + maxY) / 2,
  };

  const forehead = p[LM.foreheadTop];
  const chin = p[LM.chin];
  const fh = Math.max(1e-4, Math.abs(chin.y - forehead.y - 0)); // face height in aspect units
  // Face height measured in frame-height units is more stable for ratios (aspect already applied).
  const fhFrame = Math.max(1e-4, Math.min(box.h, chin.y - forehead.y > 0 ? chin.y - forehead.y : box.h));
  const fw = Math.max(1e-4, d(p[LM.leftFace], p[LM.rightFace]));

  const earL = eyeAspectRatio(p, LM.leftEye);
  const earR = eyeAspectRatio(p, LM.rightEye);
  const ear = (earL + earR) / 2;

  const lipGap = Math.abs(p[LM.lipBottomInner].y - p[LM.lipTopInner].y);
  const outerLipGap = Math.abs(p[LM.lipBottomOuter].y - p[LM.lipTopOuter].y);
  const jawOpen = lipGap / fhFrame;

  const mouthWidth = Math.max(1e-4, d(p[LM.mouthLeft], p[LM.mouthRight]));
  const cornerY =
    (p[LM.mouthLeft].y * 0.5 + p[LM.mouthRight].y * 0.5 + p[LM.lipTopOuter].y * 0.25 + p[LM.lipTopInner].y * 0.25) /
    1;
  // Reference: midpoint between outer upper lip and inner upper lip (stays with the upper lip when the jaw opens).
  const upperRefY = (p[LM.lipTopOuter].y + p[LM.lipTopInner].y) / 2;
  const cornerLift = (upperRefY - cornerY) / mouthWidth;
  const mouthWidthRatio = mouthWidth / fhFrame;

  // Eyebrows: height above eye centres + inner-vs-outer slope.
  const leftEyeY = LM.leftEyeRef.reduce((s, i) => s + p[i].y, 0) / LM.leftEyeRef.length;
  const rightEyeY = LM.rightEyeRef.reduce((s, i) => s + p[i].y, 0) / LM.rightEyeRef.length;
  const browTopL = Math.min(...LM.leftBrow.map((i) => p[i].y));
  const browTopR = Math.min(...LM.rightBrow.map((i) => p[i].y));
  const browL = (leftEyeY - browTopL) / fhFrame;
  const browR = (rightEyeY - browTopR) / fhFrame;
  const browInnerY = (p[LM.leftBrowInner].y + p[LM.rightBrowInner].y) / 2;
  const browOuterY = (p[LM.leftBrowOuter].y + p[LM.rightBrowOuter].y) / 2;
  const browTilt = (browOuterY - browInnerY) / fhFrame;

  // Head pose approximations (degrees).
  const nose = p[LM.noseTip];
  const midX = (p[LM.leftFace].x + p[LM.rightFace].x) / 2;
  const yawRaw = (nose.x - midX) / Math.max(1e-4, fw * 0.5);
  const yawDeg = clamp(yawRaw * 75, -75, 75);
  const rollDeg = Math.atan2(p[LM.rightFace].y - p[LM.leftFace].y, p[LM.rightFace].x - p[LM.leftFace].x) * DEG;
  const faceMidY = (forehead.y + chin.y) / 2;
  const pitchRaw = (nose.y - faceMidY) / Math.max(1e-4, fh * 0.5);
  const pitchDeg = clamp(-pitchRaw * 60 + 12, -60, 60); // ~0 at neutral upright face

  return {
    aspect,
    box,
    fw,
    fh: fhFrame,
    pose: { yaw: yawDeg, pitch: pitchDeg, roll: rollDeg },
    raw: {
      ear,
      earL,
      earR,
      jawOpen,
      outerLipGap: outerLipGap / fhFrame,
      mouthWidthRatio,
      cornerLift,
      browL,
      browR,
      browTilt,
      yawRaw,
      pitchRaw,
      rollRaw: rollDeg,
    },
    // Position of the face in frame units (0..1) for motion tracking, aspect corrected.
    pos: { x: box.cx * aspect, y: box.cy, faceWidth: (box.w * aspect) || 1 },
  };
}

export function median(values) {
  const arr = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!arr.length) return null;
  const mid = Math.floor(arr.length / 2);
  return arr.length % 2 ? arr[mid] : (arr[mid - 1] + arr[mid]) / 2;
}

/** Robust neutral baseline from a list of raw metrics (first N frames of a scan). */
export function baselineFromMetrics(list) {
  if (!list || !list.length) return null;
  const pick = (fn) => median(list.map(fn));
  const b = {
    ear: pick((m) => m.raw.ear),
    browL: pick((m) => m.raw.browL),
    browR: pick((m) => m.raw.browR),
    browTilt: pick((m) => m.raw.browTilt),
    cornerLift: pick((m) => m.raw.cornerLift),
    jawOpen: pick((m) => m.raw.jawOpen),
    yaw: pick((m) => m.pose.yaw),
    pitch: pick((m) => m.pose.pitch),
    roll: pick((m) => m.pose.roll),
    mouthWidthRatio: pick((m) => m.raw.mouthWidthRatio),
  };
  if (!Number.isFinite(b.ear) || b.ear < 0.17 || b.ear > 0.48) b.ear = clamp(Number.isFinite(b.ear) ? b.ear : 0.3, 0.24, 0.36);
  return b;
}

const DEFAULT_BASELINE = {
  ear: 0.3,
  browL: 0.075,
  browR: 0.075,
  browTilt: 0,
  cornerLift: 0,
  jawOpen: 0.002,
  yaw: 0,
  pitch: 0,
  roll: 0,
  mouthWidthRatio: 0.42,
};

/**
 * Tracks facial movement over time: head position / velocity / displacement / rotation,
 * plus blink events (used for blink rate). Works on samples produced by computeFaceMetrics.
 */
export class FaceTracker {
  constructor({ faceWidthUnits = true, windowMs = 3000 } = {}) {
    this.windowMs = windowMs;
    this.reset();
  }

  reset() {
    this.prev = null;
    this.first = { x: null, y: null };
    this.pos = null;
    this.vel = { x: 0, y: 0 };
    this.speed = 0; // face-widths per second (smoothed)
    this.peakSpeed = 0;
    this.pathLength = 0; // in face widths
    this.displacement = 0; // in face widths from start
    this.rotation = { yaw: 0, pitch: 0, roll: 0 }; // cumulative absolute travel (deg)
    this.range = { yaw: [Infinity, -Infinity], pitch: [Infinity, -Infinity], roll: [Infinity, -Infinity] };
    this.accel = 0; // jitter index (smoothed |Δv|)
    this.samples = 0;
    this.track = []; // [{t, x, y}] for sparkline / movement meter
    this.blinkTimes = [];
    this.lastEar = null;
    this.eyeClosed = false;
    this.earBaseline = 0.3;
    this.lastT = null;
  }

  setEarBaseline(ear) {
    if (Number.isFinite(ear) && ear > 0.15) this.earBaseline = ear;
  }

  /** @param {object} m metrics from computeFaceMetrics @param {number} tMs timestamp ms */
  push(m, tMs) {
    if (!m) {
      // Face lost: decay velocity, keep history.
      this.prev = null;
      this.speed *= 0.5;
      this.vel = { x: 0, y: 0 };
      this.lastT = tMs;
      return { speed: 0, blinks: this.blinkTimes.length };
    }
    const aspect = m.aspect || 1;
    const scale = Math.max(0.02, m.fw / aspect); // face width in frame-width units
    const x = m.box.cx / scale;
    const y = (m.box.cy * (1 / (aspect || 1))) / (m.fw / aspect) * 1; // normalise by face width
    const normY = m.pos.y / m.fw; // face widths from top
    const pos = { x, y: normY };

    // Rotation bookkeeping is independent of the tracker window.
    const pose = m.pose;
    if (this.prev) {
      const dt = Math.max(0.001, ((tMs - this.prev.t) / 1000));
      const dx = pos.x - this.prev.x;
      const dy = pos.y - this.prev.y;
      const step = Math.hypot(dx, dy);
      if (step < 4) {
        // Ignore implausible jumps (tracking glitches / identity switch).
        this.pathLength += step;
        this.vel.x = 0.6 * this.vel.x + 0.4 * (dx / dt);
        this.vel.y = 0.6 * this.vel.y + 0.4 * (dy / dt);
        const newSpeed = Math.hypot(this.vel.x, this.vel.y);
        this.accel = 0.7 * this.accel + 0.3 * Math.abs(newSpeed - this.speed) / dt;
        this.speed = newSpeed;
        if (this.speed > this.peakSpeed) this.peakSpeed = this.speed;
      }
      this.rotation.yaw += Math.abs(pose.yaw - this.prev.yaw);
      this.rotation.pitch += Math.abs(pose.pitch - this.prev.pitch);
      this.rotation.roll += Math.abs(pose.roll - this.prev.roll);
    }
    for (const k of ['yaw', 'pitch', 'roll']) {
      if (pose[k] < this.range[k][0]) this.range[k][0] = pose[k];
      if (pose[k] > this.range[k][1]) this.range[k][1] = pose[k];
    }
    if (this.first.x === null) {
      this.first = { x: pos.x, y: pos.y };
    }
    this.displacement = Math.hypot(pos.x - this.first.x, pos.y - this.first.y);
    this.pos = pos;
    this.prev = { x: pos.x, y: pos.y, t: tMs, yaw: pose.yaw, pitch: pose.pitch, roll: pose.roll };

    // Blink detection: EAR drops below 55% of baseline then recovers.
    const ratio = m.raw.ear / (this.earBaseline || 0.3);
    if (!this.eyeClosed && ratio < 0.55) {
      this.eyeClosed = true;
    } else if (this.eyeClosed && ratio > 0.72) {
      this.eyeClosed = false;
      this.blinkTimes.push(tMs);
    }
    this.lastEar = m.raw.ear;
    this.samples += 1;
    this.track.push({ t: tMs, x: pos.x, y: pos.y });
    while (this.track.length > 120) this.track.shift();
    return { speed: this.speed, blinks: this.blinkTimes.length };
  }

  /** Blinks in the last 10 seconds. */
  blinkRate(nowMs = Date.now()) {
    return this.blinkTimes.filter((t) => nowMs - t <= 10000).length;
  }

  /** Blinks per minute over the observed span (null when span too short). */
  blinksPerMinute(nowMs = Date.now()) {
    const span = this.samples > 1 ? Math.max(1, nowMs - (this.track[0]?.t ?? nowMs)) / 1000 : 0;
    if (span < 4) return null;
    return (this.blinkRate(nowMs) / span) * 60;
  }

  summary(nowMs = Date.now()) {
    const span = this.samples > 1 ? Math.max(0, nowMs - (this.track[0]?.t ?? nowMs)) / 1000 : 0;
    const rotRange = {
      yaw: this.range.yaw[1] < this.range.yaw[0] ? 0 : this.range.yaw[1] - this.range.yaw[0],
      pitch: this.range.pitch[1] < this.range.pitch[0] ? 0 : this.range.pitch[1] - this.range.pitch[0],
      roll: this.range.roll[1] < this.range.roll[0] ? 0 : this.range.roll[1] - this.range.roll[0],
    };
    const recent = this.track.filter((p) => nowMs - p.t <= this.windowMs);
    const sampledSpan = span > 0 ? Math.min(span, this.windowMs / 1000) : 0;
    return {
      samples: this.samples,
      spanSeconds: Number(span.toFixed(1)),
      speedNow: Number(this.speed.toFixed(2)),
      peakSpeed: Number(this.peakSpeed.toFixed(2)),
      pathLength: Number(this.pathLength.toFixed(2)),
      displacement: Number(this.displacement.toFixed(2)),
      motionIndex: Number(Math.min(100, this.pathLength * 14 + this.peakSpeed * 10).toFixed(1)),
      rotationTotal: Number((this.rotation.yaw + this.rotation.pitch + this.rotation.roll).toFixed(1)),
      rotationRange: {
        yaw: Number(rotRange.yaw.toFixed(1)),
        pitch: Number(rotRange.pitch.toFixed(1)),
        roll: Number(rotRange.roll.toFixed(1)),
      },
      jitter: Number(this.accel.toFixed(2)),
      blinks: this.blinkRate(nowMs),
      blinksPerMinute: this.blinksPerMinute(nowMs),
      recentSamples: recent.length,
      sampledSpan,
      positions: recent.map((p) => ({ x: p.x, y: p.y })),
    };
  }
}

export const DEFAULT_BASELINE_EXPORT = DEFAULT_BASELINE;
