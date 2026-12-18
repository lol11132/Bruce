// 0X_DENS TruthLab — optional OpenCV.js runtime used to cross-check dice segmentation.
// The primary Dice Scanner pipeline is pure JS (src/core/diceVision.js); OpenCV runs as a
// secondary check when its runtime can be loaded, and never blocks camera startup.
import { assetUrl } from '../lib/ui.js';

let cvPromise = null;

export function isOpenCvReady() {
  return typeof window !== 'undefined' && !!window.cv && typeof window.cv.findContours === 'function';
}

export function loadOpenCv({ timeoutMs = 26000 } = {}) {
  if (isOpenCvReady()) return Promise.resolve(window.cv);
  if (cvPromise) return cvPromise;
  cvPromise = new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, arg) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(poll);
      fn(arg);
    };
    const timer = setTimeout(() => finish(reject, new Error('OpenCV runtime timed out')), timeoutMs);
    const script = document.createElement('script');
    script.src = assetUrl('vendor/opencv.js');
    script.async = true;
    script.onerror = () => finish(reject, new Error('OpenCV runtime could not be downloaded'));
    script.onload = () => {
      const check = () => {
        const cv = window.cv;
        if (cv && typeof cv.findContours === 'function' && cv.Mat) return finish(resolve, cv);
        if (cv && typeof cv.then === 'function') {
          cv.then((mod) => {
            if (mod && typeof mod.findContours === 'function' && mod.Mat) finish(resolve, mod);
          }).catch(() => {});
        }
      };
      check();
    };
    const poll = setInterval(check, 200);
    document.head.appendChild(script);
  }).catch((err) => {
    cvPromise = null;
    throw err;
  });
  return cvPromise;
}

/**
 * Cross-check the detected die rectangle with OpenCV contour detection.
 * Returns { ok, contourCount, box } or { ok:false, error } — never throws.
 * @param {ImageData} imageData full working-frame RGBA
 * @param {{x0:number,y0:number,x1:number,y1:number}} roi normalised ROI
 * @param {{x0:number,y0:number,x1:number,y1:number,width:number,height:number}|null} die detected die in pixels
 */
export function crossCheckDieWithOpenCv(imageData, roi, die) {
  const cv = typeof window !== 'undefined' ? window.cv : null;
  if (!cv || typeof cv.findContours !== 'function') return { ok: false, error: 'runtime not ready' };
  const mats = [];
  try {
    const { width, height, data } = imageData;
    const src = cv.matFromArray(height, width, cv.CV_8UC4, data);
    mats.push(src);
    const gray = new cv.Mat();
    mats.push(gray);
    cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
    const blurred = new cv.Mat();
    mats.push(blurred);
    cv.GaussianBlur(gray, blurred, new cv.Size(5, 5), 0, 0, cv.BORDER_DEFAULT);
    const edges = new cv.Mat();
    mats.push(edges);
    cv.Canny(blurred, edges, 55, 150);
    const contours = new cv.MatVector();
    const hierarchy = new cv.Mat();
    try {
      cv.findContours(edges, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
      const rx0 = roi.x0 * width;
      const ry0 = roi.y0 * height;
      const rx1 = roi.x1 * width;
      const ry1 = roi.y1 * height;
      let best = null;
      let bestScore = -1;
      for (let i = 0; i < contours.size(); i += 1) {
        const c = contours.get(i);
        try {
          const rect = cv.boundingRect(c);
          const area = rect.width * rect.height;
          if (area < 0.004 * width * height) continue;
          if (rect.width / rect.height < 0.55 || rect.width / rect.height > 1.8) continue;
          const cx = rect.x + rect.width / 2;
          const cy = rect.y + rect.height / 2;
          if (cx < rx0 || cx > rx1 || cy < ry0 || cy > ry1) continue;
          let score = area;
          if (die && die.width > 0) {
            const centerDist = Math.hypot(cx - (die.x0 + die.x1) / 2, cy - (die.y0 + die.y1) / 2) / Math.max(1, die.width);
            score = area / (0.15 + centerDist);
          }
          if (score > bestScore) {
            bestScore = score;
            best = { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
          }
        } finally {
          c.delete();
        }
      }
      return { ok: !!best, contourCount: contours.size(), box: best };
    } finally {
      contours.delete();
      hierarchy.delete();
    }
  } catch (err) {
    return { ok: false, error: err?.message || 'OpenCV cross-check error' };
  } finally {
    for (const m of mats) {
      try {
        m.delete();
      } catch {
        /* ignore */
      }
    }
  }
}
