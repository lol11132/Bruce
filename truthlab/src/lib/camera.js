// 0X_DENS TruthLab — webcam acquisition with human-readable error mapping.

class CameraError extends Error {
  constructor(code, userMessage, cause) {
    super(userMessage);
    this.name = 'CameraError';
    this.code = code;
    this.userMessage = userMessage;
    this.cause = cause;
  }
}

export function explainCameraError(err) {
  const name = err?.name || err?.code || 'Error';
  if (name === 'CameraError') return err.userMessage;
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    return 'Camera permission was denied. Allow camera access for this site (padlock / site-settings icon next to the address bar), then press "Start camera" again.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') {
    return 'No usable camera was found on this device. Connect a webcam and reload the page.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') {
    return 'The camera is busy or blocked by another application. Close other apps or tabs using the webcam, then try again.';
  }
  return `Camera could not be started: ${err?.message || name}`;
}

/**
 * Request the user-facing camera and attach it to a <video> element.
 * Resolves once metadata is available (so videoWidth/videoHeight are valid).
 */
export async function openCamera(video, { width = 1280, height = 720 } = {}) {
  if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
    throw new CameraError(
      'unsupported',
      window.isSecureContext
        ? 'This browser does not expose camera access (getUserMedia is unavailable). Try a recent Chrome, Edge, Firefox or Safari.'
        : 'Camera access needs a secure context. Open TruthLab over HTTPS (or localhost) rather than plain http://.',
    );
  }

  const attempts = [
    {
      video: {
        facingMode: 'user',
        width: { ideal: width },
        height: { ideal: height },
      },
      audio: false,
    },
    { video: { facingMode: 'user' }, audio: false },
    { video: true, audio: false },
  ];

  let lastErr = null;
  let stream = null;
  for (const constraints of attempts) {
    try {
      stream = await navigator.mediaDevices.getUserMedia(constraints);
      break;
    } catch (err) {
      lastErr = err;
      // Permission denial will not improve with looser constraints.
      if (err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError' || err?.name === 'SecurityError') break;
    }
  }
  if (!stream) throw new CameraError(lastErr?.name || 'Error', explainCameraError(lastErr), lastErr);

  video.srcObject = stream;
  video.muted = true;
  video.playsInline = true;
  video.autoplay = true;

  await new Promise((resolve) => {
    if (video.readyState >= 2 && video.videoWidth > 0) return resolve();
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(done, 4000);
    video.addEventListener('loadedmetadata', done, { once: true });
    video.addEventListener('playing', done, { once: true });
  });

  try {
    await video.play();
  } catch {
    /* autoplay policies: muted inline video generally plays; the stream is still live */
  }
  return stream;
}

export function stopCamera(video, stream) {
  const active = stream || video?.srcObject;
  if (active && typeof active.getTracks === 'function') {
    for (const track of active.getTracks()) {
      try {
        track.stop();
      } catch {
        /* ignore */
      }
    }
  }
  if (video) {
    try {
      video.srcObject = null;
    } catch {
      /* ignore */
    }
    try {
      video.pause();
    } catch {
      /* ignore */
    }
  }
}
