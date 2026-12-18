// 0X_DENS TruthLab — dice computer-vision pipeline.
//
// Pure JavaScript on RGBA pixel buffers (no DOM APIs), so the exact same code runs
// in the live webcam loop, in the in-browser self-test, and in Node regression tests.
//
// Pipeline:
//   1. luminance conversion
//   2. illumination normalisation (box-blur background division)
//   3. Otsu threshold -> candidate polarity masks -> connected components
//   4. die-shaped component selection (area / squareness / fill ratio / centre bias)
//   5. hole-filled, eroded die face mask
//   6. Otsu segmentation of the face -> minority (pip) class -> blob filtering
//   7. geometric pip-layout validation (1..6) -> value + confidence

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

export function rgbaToLuma(rgba, width, height, out) {
  const n = width * height;
  const lum = out && out.length === n ? out : new Float32Array(n);
  for (let i = 0, p = 0; i < n; i += 1, p += 4) {
    lum[i] = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
  }
  return lum;
}

function boxBlur(src, w, h, radius) {
  const iw = w + 1;
  const integral = new Float64Array(iw * (h + 1));
  for (let y = 0; y < h; y += 1) {
    let rowSum = 0;
    const rowBase = y * w;
    const prevBase = y * iw;
    const curBase = (y + 1) * iw;
    for (let x = 0; x < w; x += 1) {
      rowSum += src[rowBase + x];
      integral[curBase + x + 1] = integral[prevBase + x + 1] + rowSum;
    }
  }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y += 1) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(h - 1, y + radius);
    for (let x = 0; x < w; x += 1) {
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(w - 1, x + radius);
      const sum =
        integral[(y1 + 1) * iw + (x1 + 1)] -
        integral[y0 * iw + (x1 + 1)] -
        integral[(y1 + 1) * iw + x0] +
        integral[y0 * iw + x0];
      out[y * w + x] = sum / ((x1 - x0 + 1) * (y1 - y0 + 1));
    }
  }
  return out;
}

/** Otsu threshold on the values selected by `mask` (optional). Returns {threshold, min, max}. */
export function otsuThreshold(values, mask = null) {
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < values.length; i += 1) {
    if (mask && !mask[i]) continue;
    const v = values[i];
    if (v < min) min = v;
    if (v > max) max = v;
  }
  if (!Number.isFinite(min) || max - min < 1e-6) {
    return { threshold: Number.isFinite(min) ? min : 0, min: 0, max: 0 };
  }
  const BINS = 256;
  const hist = new Float64Array(BINS);
  const scale = (BINS - 1) / (max - min);
  let total = 0;
  for (let i = 0; i < values.length; i += 1) {
    if (mask && !mask[i]) continue;
    let b = Math.round((values[i] - min) * scale);
    if (b < 0) b = 0;
    if (b > BINS - 1) b = BINS - 1;
    hist[b] += 1;
    total += 1;
  }
  if (!total) return { threshold: min, min, max };
  let sumAll = 0;
  for (let b = 0; b < BINS; b += 1) sumAll += b * hist[b];
  let w0 = 0;
  let sum0 = 0;
  let bestVar = -1;
  let bestBin = 0;
  for (let b = 0; b < BINS; b += 1) {
    w0 += hist[b];
    if (w0 === 0) continue;
    const w1 = total - w0;
    if (w1 === 0) break;
    sum0 += b * hist[b];
    const m0 = sum0 / w0;
    const m1 = (sumAll - sum0) / w1;
    const between = w0 * w1 * (m0 - m1) * (m0 - m1);
    if (between > bestVar) {
      bestVar = between;
      bestBin = b;
    }
  }
  return { threshold: min + (bestBin + 0.5) / scale, min, max };
}

/** 4-connected component labelling. */
export function connectedComponents(mask, w, h) {
  const labels = new Int32Array(w * h);
  const comps = [];
  const stack = new Int32Array(w * h);
  let nextLabel = 0;
  const size = w * h;
  for (let start = 0; start < size; start += 1) {
    if (!mask[start] || labels[start]) continue;
    nextLabel += 1;
    let sp = 0;
    stack[sp++] = start;
    labels[start] = nextLabel;
    let area = 0;
    let x0 = w;
    let y0 = h;
    let x1 = -1;
    let y1 = -1;
    let sx = 0;
    let sy = 0;
    let borderMask = 0;
    while (sp > 0) {
      const p = stack[--sp];
      const x = p % w;
      const y = (p - x) / w;
      area += 1;
      sx += x;
      sy += y;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      if (x === 0) borderMask |= 1;
      if (x === w - 1) borderMask |= 2;
      if (y === 0) borderMask |= 4;
      if (y === h - 1) borderMask |= 8;
      if (x > 0 && mask[p - 1] && !labels[p - 1]) {
        labels[p - 1] = nextLabel;
        stack[sp++] = p - 1;
      }
      if (x < w - 1 && mask[p + 1] && !labels[p + 1]) {
        labels[p + 1] = nextLabel;
        stack[sp++] = p + 1;
      }
      if (y > 0 && mask[p - w] && !labels[p - w]) {
        labels[p - w] = nextLabel;
        stack[sp++] = p - w;
      }
      if (y < h - 1 && mask[p + w] && !labels[p + w]) {
        labels[p + w] = nextLabel;
        stack[sp++] = p + w;
      }
    }
    const borderCount =
      (borderMask & 1 ? 1 : 0) + (borderMask & 2 ? 1 : 0) + (borderMask & 4 ? 1 : 0) + (borderMask & 8 ? 1 : 0);
    comps.push({
      id: nextLabel,
      area,
      x0,
      y0,
      x1,
      y1,
      cx: sx / area,
      cy: sy / area,
      borderMask,
      borderCount,
    });
  }
  return { labels, comps, count: comps.length };
}

function erodeMask(mask, w, h, iterations) {
  let src = mask;
  for (let it = 0; it < iterations; it += 1) {
    const dst = new Uint8Array(w * h);
    for (let y = 1; y < h - 1; y += 1) {
      const row = y * w;
      for (let x = 1; x < w - 1; x += 1) {
        const p = row + x;
        if (src[p] && src[p - 1] && src[p + 1] && src[p - w] && src[p + w]) dst[p] = 1;
      }
    }
    src = dst;
  }
  return src;
}

function fillRowHoles(mask, w, h) {
  const dst = mask.slice();
  for (let y = 0; y < h; y += 1) {
    const row = y * w;
    let first = -1;
    let last = -1;
    for (let x = 0; x < w; x += 1) {
      if (mask[row + x]) {
        if (first < 0) first = x;
        last = x;
      }
    }
    if (first >= 0 && last > first) {
      for (let x = first; x <= last; x += 1) dst[row + x] = 1;
    }
  }
  return dst;
}

function fillColumnHoles(mask, w, h) {
  const dst = mask.slice();
  for (let x = 0; x < w; x += 1) {
    let first = -1;
    let last = -1;
    for (let y = 0; y < h; y += 1) {
      if (mask[y * w + x]) {
        if (first < 0) first = y;
        last = y;
      }
    }
    if (first >= 0 && last > first) {
      for (let y = first; y <= last; y += 1) dst[y * w + x] = 1;
    }
  }
  return dst;
}

function classStats(values, indices, threshold) {
  let belowCount = 0;
  let aboveCount = 0;
  let belowSum = 0;
  let aboveSum = 0;
  for (let i = 0; i < indices.length; i += 1) {
    const v = values[indices[i]];
    if (v < threshold) {
      belowCount += 1;
      belowSum += v;
    } else {
      aboveCount += 1;
      aboveSum += v;
    }
  }
  return {
    below: { count: belowCount, mean: belowCount ? belowSum / belowCount : 0 },
    above: { count: aboveCount, mean: aboveCount ? aboveSum / aboveCount : 0 },
  };
}

// ---------------------------------------------------------------------------
// Geometric validation of pip layouts (rotation tolerant)
// ---------------------------------------------------------------------------
const rangeScore = (x, lo, hi, soft) => clamp(Math.min((x - lo) / soft, (hi - x) / soft), 0, 1);

function dist(a, b) {
  return Math.hypot(a.u - b.u, a.v - b.v);
}

function radius(p) {
  return Math.hypot(p.u - 0.5, p.v - 0.5);
}

function angularGaps(points) {
  const angles = points
    .map((p) => Math.atan2(p.v - 0.5, p.u - 0.5))
    .sort((a, b) => a - b);
  const gaps = [];
  for (let i = 0; i < angles.length; i += 1) {
    const next = i === angles.length - 1 ? angles[0] + Math.PI * 2 : angles[i + 1];
    gaps.push(((next - angles[i]) * 180) / Math.PI);
  }
  return gaps;
}

/**
 * Score how well `count` pip centres (normalised to the die bounding box, 0..1)
 * match the canonical layout of that die face. Returns 0..1.
 */
export function pipLayoutScore(count, pts) {
  if (!pts || pts.length !== count) return 0;
  const P = pts.map((p) => ({ u: p.u, v: p.v }));
  if (count === 1) {
    return clamp(1 - (radius(P[0]) - 0.06) / 0.24, 0, 1);
  }
  if (count === 2) {
    const d = dist(P[0], P[1]);
    const mid = { u: (P[0].u + P[1].u) / 2, v: (P[0].v + P[1].v) / 2 };
    const dScore = rangeScore(d, 0.22, 0.95, 0.12);
    const midScore = clamp(1 - radius(mid) / 0.3, 0, 1);
    return clamp(0.55 * dScore + 0.45 * midScore, 0, 1);
  }
  if (count === 3) {
    let a = 0;
    let b = 1;
    let c = 2;
    let best = -1;
    const pairs = [
      [0, 1, 2],
      [0, 2, 1],
      [1, 2, 0],
    ];
    for (const [i, j, k] of pairs) {
      const d = dist(P[i], P[j]);
      if (d > best) {
        best = d;
        a = i;
        b = j;
        c = k;
      }
    }
    const A = P[a];
    const B = P[b];
    const C = P[c];
    const v1 = { u: A.u - C.u, v: A.v - C.v };
    const v2 = { u: B.u - C.u, v: B.v - C.v };
    const cosA = (v1.u * v2.u + v1.v * v2.v) / (Math.hypot(v1.u, v1.v) * Math.hypot(v2.u, v2.v) || 1);
    const angle = (Math.acos(clamp(cosA, -1, 1)) * 180) / Math.PI;
    const collinear = clamp(1 - Math.abs(180 - angle) / 45, 0, 1);
    const center = clamp(1 - radius(C) / 0.28, 0, 1);
    const dA = dist(C, A);
    const dB = dist(C, B);
    const balance = clamp(1 - Math.abs(dA - dB) / (0.35 * Math.max(dA, dB) || 1), 0, 1);
    const span = rangeScore(best, 0.32, 1.15, 0.15);
    return clamp(0.35 * collinear + 0.3 * center + 0.2 * balance + 0.15 * span, 0, 1);
  }
  if (count === 4) {
    const radial = P.reduce((sum, p) => sum + rangeScore(radius(p), 0.2, 0.74, 0.12), 0) / 4;
    const gaps = angularGaps(P);
    const angular = gaps.reduce((sum, g) => sum + rangeScore(g, 40, 140, 26), 0) / gaps.length;
    return clamp(0.45 * radial + 0.55 * angular, 0, 1);
  }
  if (count === 5) {
    const sorted = P.slice().sort((p, q) => radius(p) - radius(q));
    const centre = sorted[0];
    const ring = sorted.slice(1);
    const centreScore = clamp(1 - (radius(centre) - 0.04) / 0.2, 0, 1);
    const radial = ring.reduce((sum, p) => sum + rangeScore(radius(p), 0.22, 0.74, 0.12), 0) / 4;
    const gaps = angularGaps(ring);
    const angular = gaps.reduce((sum, g) => sum + rangeScore(g, 40, 140, 26), 0) / gaps.length;
    return clamp(0.38 * centreScore + 0.3 * radial + 0.32 * angular, 0, 1);
  }
  if (count === 6) {
    const radii = P.map((p) => rangeScore(radius(p), 0.16, 0.68, 0.15));
    const radial = radii.reduce((s, v) => s + v, 0) / radii.length;
    const gaps = angularGaps(P);
    const gapScore = gaps.reduce((sum, g) => sum + rangeScore(g, 22, 118, 22), 0) / gaps.length;
    const wideGaps = gaps.filter((g) => g >= 62).length;
    const structure = wideGaps === 2 ? 1 : wideGaps === 1 ? 0.35 : 0;
    let minPair = Infinity;
    for (let i = 0; i < P.length; i += 1) {
      for (let j = i + 1; j < P.length; j += 1) {
        const d = dist(P[i], P[j]);
        if (d < minPair) minPair = d;
      }
    }
    const pairScore = rangeScore(minPair, 0.12, 0.5, 0.07);
    return clamp(0.35 * gapScore + 0.25 * radial + 0.2 * pairScore + 0.2 * structure, 0, 1);
  }
  return 0;
}

// ---------------------------------------------------------------------------
// Main frame analysis
// ---------------------------------------------------------------------------
/**
 * @param {Uint8ClampedArray|Uint8Array} rgba RGBA pixels, length width*height*4
 * @param {number} width
 * @param {number} height
 * @param {object} [options]
 * @returns {object} detection result
 */
export function analyzeDiceFrame(rgba, width, height, options = {}) {
  const opts = {
    minDieAreaFrac: 0.005,
    maxDieAreaFrac: 0.5,
    aspectMin: 0.62,
    aspectMax: 1.62,
    minFill: 0.55,
    minDiePx: 16,
    maxErodePx: 8,
    minContrast: 24,
    minLayout: 0.35,
    roi: { x0: 0, y0: 0, x1: 1, y1: 1 },
    ...options,
  };
  const w = width;
  const h = height;
  const n = w * h;
  const result = {
    frame: { width: w, height: h },
    die: null,
    pips: [],
    value: 0,
    confidence: 0,
    quality: 'ok',
    reason: '',
    metrics: {},
  };
  if (!rgba || rgba.length < n * 4) {
    result.quality = 'invalid';
    result.reason = 'No pixel data';
    return result;
  }

  const lum = rgbaToLuma(rgba, w, h);
  let sum = 0;
  for (let i = 0; i < n; i += 1) sum += lum[i];
  const meanLuma = sum / n;
  result.metrics.meanLuma = Math.round(meanLuma);
  if (meanLuma < 22) {
    result.quality = 'low-light';
    result.reason = 'Scene is too dark — add light on the die';
    return result;
  }

  // --- 2. illumination normalisation ---
  const blurRadius = Math.max(6, Math.round(Math.min(w, h) / 8));
  const background = boxBlur(lum, w, h, blurRadius);
  const norm = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    norm[i] = background[i] > 4 ? clamp((lum[i] / background[i]) * 128, 0, 255) : lum[i];
  }

  // --- ROI ---
  const rx0 = Math.floor(clamp(opts.roi.x0, 0, 1) * w);
  const ry0 = Math.floor(clamp(opts.roi.y0, 0, 1) * h);
  const rx1 = Math.ceil(clamp(opts.roi.x1, 0, 1) * w) - 1;
  const ry1 = Math.ceil(clamp(opts.roi.y1, 0, 1) * h) - 1;
  const roiCx = (rx0 + rx1) / 2;
  const roiCy = (ry0 + ry1) / 2;
  const roiDiag = Math.hypot(rx1 - rx0, ry1 - ry0) || 1;

  // --- 3. Otsu + candidate masks ---
  const { threshold: normT } = otsuThreshold(norm);
  result.metrics.threshold = Number(normT.toFixed(1));
  const brightMask = new Uint8Array(n);
  const darkMask = new Uint8Array(n);
  for (let i = 0; i < n; i += 1) {
    if (norm[i] >= normT) brightMask[i] = 1;
    else darkMask[i] = 1;
  }

  // --- 4. die-shaped component selection ---
  let bestCandidate = null;
  for (const polarity of ['bright', 'dark']) {
    const mask = polarity === 'bright' ? brightMask : darkMask;
    const { labels, comps } = connectedComponents(mask, w, h);
    for (const comp of comps) {
      const areaFrac = comp.area / n;
      if (areaFrac < opts.minDieAreaFrac || areaFrac > opts.maxDieAreaFrac) continue;
      const bw = comp.x1 - comp.x0 + 1;
      const bh = comp.y1 - comp.y0 + 1;
      if (Math.min(bw, bh) < opts.minDiePx) continue;
      const aspect = bw / bh;
      if (aspect < opts.aspectMin || aspect > opts.aspectMax) continue;
      const fill = comp.area / (bw * bh);
      if (fill < opts.minFill) continue;
      if (comp.borderCount > 1) continue;
      if (comp.cx < rx0 || comp.cx > rx1 || comp.cy < ry0 || comp.cy > ry1) continue;
      const centerDist = Math.hypot(comp.cx - roiCx, comp.cy - roiCy) / roiDiag;
      const centerBias = 1 / (1 + 1.6 * centerDist);
      const squareness = clamp(1 - Math.abs(aspect - 1) * 0.9, 0.25, 1);
      const score = fill * squareness * centerBias * Math.sqrt(areaFrac);
      if (!bestCandidate || score > bestCandidate.score) {
        bestCandidate = { comp, labels, polarity, areaFrac, bw, bh, aspect, fill, score };
      }
    }
  }

  if (!bestCandidate) {
    result.quality = 'no-die';
    result.reason = 'No die-shaped object found in the guide';
    return result;
  }

  const { comp, labels, bw, bh, fill, aspect } = bestCandidate;
  const x0 = comp.x0;
  const y0 = comp.y0;
  const x1 = comp.x1;
  const y1 = comp.y1;
  const size = Math.min(bw, bh);
  result.die = {
    x0,
    y0,
    x1,
    y1,
    width: bw,
    height: bh,
    cx: comp.cx,
    cy: comp.cy,
    size,
    nx: comp.cx / w,
    ny: comp.cy / h,
    ns: size / Math.min(w, h),
    fill,
    aspect,
    area: comp.area,
  };

  // --- 5. solid die mask (fill pips/holes, then erode away the rim) ---
  const compMask = new Uint8Array(n);
  for (let i = 0; i < n; i += 1) {
    if (labels[i] === comp.id) compMask[i] = 1;
  }
  let dieMask = fillRowHoles(fillColumnHoles(compMask, w, h), w, h);
  const erodeIters = clamp(Math.round(size * 0.05), 2, opts.maxErodePx);
  const faceMask = erodeMask(dieMask, w, h, erodeIters);
  dieMask = null;

  const faceIdx = [];
  for (let i = 0; i < n; i += 1) {
    if (faceMask[i]) faceIdx.push(i);
  }
  if (faceIdx.length < 30) {
    result.quality = 'no-die';
    result.reason = 'Die area too small to read — move the die closer';
    return result;
  }
  const faceArea = faceIdx.length;

  // --- 6. pip segmentation inside the die face ---
  const { threshold: pipT } = otsuThreshold(lum, faceMask);
  const stats = classStats(lum, faceIdx, pipT);
  const contrast = Math.abs(stats.above.mean - stats.below.mean);
  result.metrics.contrast = Math.round(contrast);
  if (contrast < opts.minContrast) {
    result.quality = 'low-contrast';
    result.reason = 'Pips are barely visible — increase contrast / lighting';
    return result;
  }
  // Minority class inside the face is the pip candidate set.
  const belowFrac = stats.below.count / faceArea;
  const pipsAreDark = belowFrac <= 0.5;
  const pipFrac = pipsAreDark ? belowFrac : 1 - belowFrac;
  result.metrics.pipFrac = Number(pipFrac.toFixed(3));
  if (pipFrac < 0.011 || pipFrac > 0.34) {
    result.quality = 'no-pips';
    result.reason = 'No distinct pip pattern found on the die face';
    return result;
  }

  const pipMask = new Uint8Array(n);
  for (let i = 0; i < n; i += 1) {
    if (!faceMask[i]) continue;
    const v = lum[i];
    const isPip = pipsAreDark ? v < pipT : v >= pipT;
    if (isPip) pipMask[i] = 1;
  }

  const { comps: blobs } = connectedComponents(pipMask, w, h);
  const inset = size * 0.035;
  const minPipR = size * 0.035;
  const maxPipR = size * 0.17;
  const pips = [];
  for (const blob of blobs) {
    const bwid = blob.x1 - blob.x0 + 1;
    const bhei = blob.y1 - blob.y0 + 1;
    const blobAspect = bwid / bhei;
    if (blobAspect < 0.45 || blobAspect > 2.2) continue;
    const blobFill = blob.area / (bwid * bhei);
    if (blobFill < 0.46) continue;
    const equivR = Math.sqrt(blob.area / Math.PI);
    if (equivR < minPipR || equivR > maxPipR) continue;
    if (
      blob.x0 < x0 + inset ||
      blob.x1 > x1 - inset ||
      blob.y0 < y0 + inset ||
      blob.y1 > y1 - inset
    ) {
      continue;
    }
    pips.push({
      x: blob.x0 + (bwid - 1) / 2,
      y: blob.y0 + (bhei - 1) / 2,
      cx: Number(blob.cx.toFixed(2)),
      cy: Number(blob.cy.toFixed(2)),
      r: Number(equivR.toFixed(2)),
      area: blob.area,
      bw: bwid,
      bh: bhei,
      fill: blobFill,
      u: Number((((blob.cx - x0) / bw)).toFixed(4)),
      v: Number((((blob.cy - y0) / bh)).toFixed(4)),
    });
  }

  if (!pips.length) {
    result.quality = 'no-pips';
    result.reason = 'No pips detected — check lighting and focus';
    return result;
  }
  if (pips.length > 6) {
    result.quality = 'uncertain';
    result.reason = `Detected ${pips.length} pip-like blobs (more than 6) — clean the surface / reduce glare`;
    result.metrics.blobs = pips.length;
    return result;
  }

  // --- 7. layout validation + confidence ---
  pips.sort((a, b) => radius({ u: a.u, v: a.v }) - radius({ u: b.u, v: b.v }));
  const layout = pipLayoutScore(pips.length, pips);
  const contrastScore = clamp((contrast - opts.minContrast) / 70, 0, 1);
  const fillScore = pips.reduce((s, p) => s + clamp(p.fill / 0.785, 0, 1), 0) / pips.length;
  const areas = pips.map((p) => p.area);
  const meanArea = areas.reduce((s, v) => s + v, 0) / areas.length;
  const variance = areas.reduce((s, v) => s + (v - meanArea) ** 2, 0) / areas.length;
  const uniformity = clamp(1 - Math.sqrt(variance) / (meanArea || 1) * 1.6, 0, 1);
  const dieScore = clamp(1 - Math.abs(aspect - 1) * 0.9, 0.2, 1) * clamp(fill / 0.78, 0, 1);

  result.metrics.layout = Number(layout.toFixed(3));
  result.metrics.erode = erodeIters;
  result.pips = pips.map((p) => ({
    x: p.x,
    y: p.y,
    r: p.r,
    u: p.u,
    v: p.v,
    area: p.area,
  }));

  if (layout < opts.minLayout) {
    result.quality = 'uncertain';
    result.reason = 'Pip blobs found but the layout is not a valid die face';
    result.value = 0;
    result.confidence = 0;
    return result;
  }

  const confidence = clamp(
    0.3 * contrastScore + 0.22 * fillScore + 0.13 * uniformity + 0.25 * layout + 0.1 * dieScore,
    0,
    1,
  );
  result.value = pips.length;
  result.confidence = Number(confidence.toFixed(3));
  if (confidence < 0.45) {
    result.quality = 'uncertain';
    result.reason = 'Recognition is uncertain — improve lighting or steady the camera';
  } else {
    result.quality = 'ok';
    result.reason = '';
  }
  return result;
}
