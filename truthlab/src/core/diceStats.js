// 0X_DENS TruthLab — experimental dice statistics.
// Counts observed rolls, compares against the theoretical fair-die distribution
// and exposes an explicitly *experimental* estimate (never a prediction of a fair die).

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const LANCZOS = [
  676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059,
  12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
];

function logGamma(x) {
  if (x < 0.5) {
    return Math.log(Math.PI / Math.sin(Math.PI * x)) - logGamma(1 - x);
  }
  const z = x - 1;
  let a = 0.99999999999980993;
  const t = z + 7.5;
  for (let i = 0; i < LANCZOS.length; i += 1) a += LANCZOS[i] / (z + i + 1);
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(a);
}

/** Regularised upper incomplete gamma Q(a, x) via series / continued fraction. */
function gammaIncQ(a, x) {
  if (x <= 0) return 1;
  if (x < a + 1) {
    // series for P(a, x)
    let ap = a;
    let sum = 1 / a;
    let del = sum;
    for (let n = 1; n <= 300; n += 1) {
      ap += 1;
      del *= x / ap;
      sum += del;
      if (Math.abs(del) < Math.abs(sum) * 1e-12) break;
    }
    const P = sum * Math.exp(-x + a * Math.log(x) - logGamma(a));
    return clamp(1 - P, 0, 1);
  }
  // Lentz continued fraction for Q(a, x)
  const tiny = 1e-300;
  let b = x + 1 - a;
  let c = 1 / tiny;
  let d = 1 / b;
  let h = d;
  for (let i = 1; i <= 300; i += 1) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < tiny) d = tiny;
    c = b + an / c;
    if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-12) break;
  }
  const Q = Math.exp(-x + a * Math.log(x) - logGamma(a)) * h;
  return clamp(Q, 0, 1);
}

/** Survival function P(X >= x) for a chi-square distribution with `df` degrees of freedom. */
export function chiSquareSurvival(x, df) {
  if (!Number.isFinite(x) || x <= 0) return 1;
  if (df <= 0) return 0;
  return gammaIncQ(df / 2, x / 2);
}

export const FACES = [1, 2, 3, 4, 5, 6];
export const FAIR = 1 / 6;

/** Experimental dice model built from observed recognitions (persisted by the UI). */
export class DiceStats {
  constructor(counts) {
    this.counts =
      Array.isArray(counts) && counts.length === 6
        ? counts.map((c) => Math.max(0, Math.floor(Number(c) || 0)))
        : [0, 0, 0, 0, 0, 0];
  }

  static fromJSON(json) {
    if (!json) return new DiceStats();
    try {
      const parsed = typeof json === 'string' ? JSON.parse(json) : json;
      return new DiceStats(parsed?.counts);
    } catch {
      return new DiceStats();
    }
  }

  toJSON() {
    return { counts: [...this.counts], total: this.total };
  }

  get total() {
    return this.counts.reduce((s, c) => s + c, 0);
  }

  add(value) {
    const v = Math.floor(Number(value));
    if (!(v >= 1 && v <= 6)) return false;
    this.counts[v - 1] += 1;
    return true;
  }

  remove(value) {
    const v = Math.floor(Number(value));
    if (!(v >= 1 && v <= 6)) return false;
    if (this.counts[v - 1] <= 0) return false;
    this.counts[v - 1] -= 1;
    return true;
  }

  reset() {
    this.counts = [0, 0, 0, 0, 0, 0];
  }

  /** Raw observed frequency per face (zero when nothing rolled yet). */
  empirical() {
    const t = this.total;
    return this.counts.map((c) => (t ? c / t : 0));
  }

  /** Laplace-smoothed experimental estimate: (count + 1) / (n + 6). */
  posterior() {
    const t = this.total;
    return this.counts.map((c) => (c + 1) / (t + 6));
  }

  theoretical() {
    return new Array(6).fill(FAIR);
  }

  chiSquare() {
    const t = this.total;
    if (t === 0) return 0;
    const expected = t / 6;
    return this.counts.reduce((s, c) => s + (c - expected) ** 2 / expected, 0);
  }

  pValue() {
    if (this.total === 0) return 1;
    return chiSquareSurvival(this.chiSquare(), 5);
  }

  /** Experimental forecast of the next observation from the posterior estimate. */
  forecast() {
    const post = this.posterior();
    let best = 0;
    for (let i = 1; i < 6; i += 1) if (post[i] > post[best]) best = i;
    return {
      value: best + 1,
      probability: post[best],
      confidence: this.total >= 12 ? 'moderate' : this.total >= 6 ? 'low' : 'very low',
      theoretical: FAIR,
    };
  }

  verdict() {
    const t = this.total;
    if (t < 12) {
      return {
        level: 'insufficient',
        label: 'Collecting data',
        text: `Only ${t} recognised roll${t === 1 ? '' : 's'} so far. At least 12 are needed before the χ² test says anything useful, and a fair die still looks lumpy in small samples.`,
      };
    }
    const p = this.pValue();
    if (p < 0.05) {
      return {
        level: 'unusual',
        label: 'Statistically unusual',
        text: `χ² is high (p ≈ ${formatP(p)}). Either the die is biased, or a face is being misread by the scanner — correct wrong readings before drawing conclusions.`,
      };
    }
    return {
      level: 'consistent',
      label: 'Consistent with fair',
      text: `χ² p ≈ ${formatP(p)} — this sample is statistically compatible with an unbiased die. Experimental estimates below are history, not predictions: every fair face stays at 1/6.`,
    };
  }
}

export function formatP(p) {
  if (!Number.isFinite(p)) return 'n/a';
  if (p < 0.0001) return '< 0.0001';
  if (p < 0.001) return p.toExponential(1);
  return p.toFixed(3);
}
