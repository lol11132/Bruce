// 0X_DENS TruthLab — MediaPipe Tasks Vision face landmarker loader.
// Everything is self-hosted: WASM runtime in public/mediapipe/wasm, model in public/models.
import { FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';
import { assetUrl } from '../lib/ui.js';

let landmarkerPromise = null;
let loaded = false;
let lastTs = 0;

/** Strictly increasing timestamp for detectForVideo, shared across all modules. */
export function nextDetectTimestamp() {
  lastTs = Math.max(performance.now(), lastTs + 1);
  return lastTs;
}

export function isFaceModelReady() {
  return loaded;
}

/**
 * Load and cache the FaceLandmarker (GPU delegate, falling back to CPU).
 * @param {{onProgress?: (label: string, fraction: number) => void}} [options]
 */
export async function loadFaceLandmarker({ onProgress } = {}) {
  if (!landmarkerPromise) {
    landmarkerPromise = (async () => {
      onProgress?.('Loading vision runtime', 0.15);
      let fileset;
      try {
        fileset = await FilesetResolver.forVisionTasks(assetUrl('mediapipe/wasm'));
      } catch (err) {
        throw new Error(
          'The MediaPipe WebAssembly runtime could not be loaded from ./mediapipe/wasm. Run "npm run build" (or "npm start") so the assets are in place.',
        );
      }
      onProgress?.('Loading face landmark model (3.6 MB)', 0.5);
      const build = (delegate) => ({
        baseOptions: { modelAssetPath: assetUrl('models/face_landmarker.task'), delegate },
        runningMode: 'VIDEO',
        numFaces: 1,
        minFaceDetectionConfidence: 0.45,
        minFacePresenceConfidence: 0.45,
        minTrackingConfidence: 0.45,
        outputFaceBlendshapes: false,
        outputFacialTransformationMatrixes: false,
      });
      let landmarker;
      try {
        landmarker = await FaceLandmarker.createFromOptions(fileset, build('GPU'));
      } catch (gpuErr) {
        try {
          landmarker = await FaceLandmarker.createFromOptions(fileset, build('CPU'));
        } catch (cpuErr) {
          throw new Error(
            'The face landmark model failed to initialise. Check that ./models/face_landmarker.task is served correctly and that WebAssembly is enabled.',
          );
        }
      }
      onProgress?.('Face model ready', 1);
      loaded = true;
      return landmarker;
    })().catch((err) => {
      landmarkerPromise = null;
      loaded = false;
      throw err instanceof Error ? err : new Error(String(err));
    });
  }
  return landmarkerPromise;
}

/**
 * Run landmark detection on a video frame.
 * @param {FaceLandmarker} landmarker
 * @param {HTMLVideoElement|HTMLCanvasElement|HTMLImageElement} source
 * @param {number} timestampMs strictly increasing
 * @returns {Array<{x:number,y:number,z:number}>|null} 478 landmarks (normalised) of the first face
 */
export function detectFaceLandmarks(landmarker, source, timestampMs) {
  const result = landmarker.detectForVideo(source, timestampMs);
  const landmarks = result?.faceLandmarks?.[0];
  return landmarks && landmarks.length ? landmarks : null;
}
