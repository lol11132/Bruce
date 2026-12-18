# 0X_DENS TruthLab

An on-device computer-vision lab that runs entirely in your browser: a **Face Scanner**, a **Dice Scanner** and a **Video Analyzer**, wrapped in a dark-navy cyberpunk interface built with plain HTML, CSS and JavaScript (bundled by Vite).

> **Ethics first:** TruthLab never claims to detect lies. Facial expressions, micro-movements and speech are reported as *observations* and *claims that may need fact-checking* — never as proof of deception.

## The three modules

### 01 · Face Scanner
- Uses the device webcam (`getUserMedia`) — permission is requested by the browser and never stored.
- Detects up to 477 3-D facial landmarks per frame with MediaPipe **Face Landmarker** (bundled locally, no CDN).
- Tracks facial movement: head yaw / pitch / roll, rotation travel, head path (in face widths), peak speed, eye blinks, jitter score and FPS.
- Counts eye blinks and feeds a descriptive expression-scoring engine (blendshape deltas against a neutral baseline).
- **Neutral calibration**: takes ~24 frames (~2 s) of a relaxed face to build your baseline; recalibrate any time.
- Shows a timestamped **observation feed** ("Eyes narrowed", "Mouth corners raised", "Head turning left", …) plus a movement sparkline.
- Download a JSON session report. Observations are descriptive, not diagnostic.

### 02 · Dice Scanner
- Uses the device webcam to find **one physical die** inside a dashed scan box (ROI preset selector: centre / full frame / timer).
- Computer vision pipeline (all local): Otsu luminance threshold → connected components → die candidate scoring (area, aspect, fill ratio, ROI) → pip detection → canonical six-layout geometric scoring → final face 1–6 with a confidence score.
- **Movement tracking**: motion-energy smoothing detects rolling vs settled states; a die that settles is auto-logged (after ~4 consistent frames) or logged manually with **Add reading**.
- Optional **OpenCV.js** contour cross-check runs in the background when available and reports its status.
- **Experimental prediction panel**: per-face frequencies, next-face forecast, χ² fairness statistic, p-value and a verdict. With fewer than 12 logged rolls the verdict stays *insufficient data*; the wording always states that these are experimental estimates from camera observations that **cannot predict a random roll**.
- Roll history is stored in your browser (`localStorage`) and can be undone, cleared or exported as JSON.

### 03 · Video Analyzer
- **Upload MP4 / WebM / MOV** (any `video/*` the browser can decode) or load the bundled sample clip.
- **YouTube URLs** (`youtube.com/watch`, `youtu.be`, `/shorts/`, `/embed/`) load an official privacy-enhanced **YouTube preview** (`youtube-nocookie.com`). Frames of a third-party YouTube stream cannot be analysed in-browser, so the UI labels it clearly as *preview only*.
- **Frame & facial-movement analysis** for local files: samples up to 24 frames evenly across the clip, runs the bundled Face Landmarker on each, and reports faces found, dominant expression, head rotation travel, head path, peak speed, yaw/pitch/roll ranges and a per-segment expression timeline with thumbnails.
- **Speech transcription where possible**: uses the browser's **Web Speech API** (`SpeechRecognition`) while the clip plays, with language selection. When the API or audio capture is unavailable, the UI explains why and you can paste **SRT / WebVTT / timed lines / plain text** instead. Timed transcripts can be exported as `.txt` or `.srt`.
- **Claim extraction**: rule-based, explainable heuristics flag sentences worth fact-checking (statistics, studies, causal claims, absolutes, promises, named sources …) with a category, score and reasons. Each claim links to a web search and can be marked as checked. Export claims as JSON.
- The module repeats the disclaimer: facial expressions never prove that someone is lying.

## Tech stack & project structure

```
truthlab/
├── index.html                 # single-page app shell (3 module views)
├── server.js                  # production static server + /api/health + /api/export.zip
├── vite.config.js             # base './' so the build is relocatable
├── scripts/
│   ├── prepare-assets.mjs     # copies MediaPipe WASM into public/, verifies bundled assets
│   ├── export.mjs             # builds a standalone project ZIP from the CLI
│   └── zip.mjs                # dependency-free ZIP writer (STORE)
├── public/
│   ├── models/face_landmarker.task   # MediaPipe face model (~3.7 MB, local)
│   ├── vendor/opencv.js              # OpenCV.js build (~11 MB, optional cross-check)
│   ├── mediapipe/wasm/               # copied from @mediapipe/tasks-vision at build time
│   └── samples/portrait.jpg, sample.webm, sample-transcript.txt
├── src/
│   ├── main.js                # hash router, module lifecycle, export button, health ping
│   ├── styles.css             # dark-navy cyberpunk design system (responsive)
│   ├── lib/ui.js              # DOM helpers, meters, bars, downloads, toasts
│   ├── lib/camera.js          # getUserMedia wrapper + friendly error explanations
│   ├── core/faceMetrics.js    # geometry metrics, FaceTracker, baseline statistics
│   ├── core/expressions.js    # blendshapes, expression scoring, observations
│   ├── core/diceVision.js     # image processing & die/pip classification
│   ├── core/diceStats.js      # empirical/posterior statistics, χ², verdict
│   ├── core/transcript.js     # SRT/VTT/plain parsing, word timing, captions
│   ├── core/claims.js         # claim-worthiness heuristics
│   ├── vision/faceEngine.js   # MediaPipe Face Landmarker loader
│   ├── vision/opencvEngine.js # lazy OpenCV.js loader + contour cross-check
│   └── modules/face.js · dice.js · video.js   # module controllers
├── tests/                     # node:test unit tests for the core algorithms
├── Dockerfile                 # at the repository root (Alpine, non-root, port 3000)
└── package.json
```

There is no backend database: camera frames, video files and transcripts never leave the device. The only server endpoints are static files, `/api/health` and `/api/export.zip`.

## Requirements

- **Node.js ≥ 20.19** (for dev/build/server) — any modern Chromium, Firefox or Safari browser for use.
- Webcam access needs a **secure context**: `https://…` or `http://localhost`.
- The production server binds `0.0.0.0:3000` (override with `PORT` / `HOST`).

## Run it

```bash
cd truthlab
npm install
npm run dev          # Vite dev server on http://127.0.0.1:5173
```

Production build and server:

```bash
npm run build        # copies MediaPipe WASM into public/, builds dist/
npm start            # serves dist/ on http://0.0.0.0:3000 (also /api/health and /api/export.zip)
```

Docker (from the repository root):

```bash
docker build -t 0xdens-truthlab .
docker run --rm -p 3000:3000 0xdens-truthlab
```

## Export the project

Three equivalent ways:

1. **In the app**: click **Export project ZIP** in the header. The server streams `/api/export.zip` — a ZIP containing `0xdens-truthlab/` with the complete source and the built `dist/` bundle. (The intro view also links to it.)
2. **CLI**: `npm run export` inside `truthlab/` — creates `0xdens-truthlab.zip` without a browser.
3. **GitHub**: the repository itself is the canonical source; `dist/` is included in the server-side ZIP so an exported copy can be served statically (`dist/index.html` + any static server; the optional `/api/export.zip` button works only when served by `server.js`).

The exported `dist/` uses relative paths, so it runs from any sub-folder or static host.
The large binary assets (`public/models`, `public/vendor/opencv.js`) are not embedded in the server-side ZIP to keep it small; the source ZIP contains `scripts/prepare-assets.mjs` and a short note describing where those files live (`public/models`, `public/vendor`). Copy them from the repository or the built `dist/` when relocating by hand. CLI export (`npm run export`) zips the entire working folder (excluding `node_modules`).

## Privacy & security notes

- Everything vision-related runs on-device; no frames, audio, transcripts or dice history are uploaded.
- The only network calls are to the same origin (static assets, `/api/health`, `/api/export.zip`); third-party YouTube embeds load only after you paste a YouTube URL.
- No API keys, accounts or trackers are required.
- Web Speech transcription is performed by the browser's own speech service, which may contact the browser vendor; if that is not acceptable, leave speech recognition idle and paste an existing transcript instead.
- Content-Security-Policy is set by `server.js` (`default-src 'self'`, explicit allow-list for the YouTube embed, `wasm-unsafe-eval` for MediaPipe/OpenCV).

## Accuracy limits (read me)

- **Dice**: works best with one matte die with strong pip contrast, even lighting, the die fully inside the scan box, and a plain background. Low light, glare, patterned surfaces, cropped dice or multiple dice in the box will produce "no die"/"low contrast"/"uncertain" states rather than guesses. The statistics describe what the camera observed in this session — a fair die always has 16.7 % per face and no camera can predict a genuinely random roll.
- **Face**: expression scores are relative to your calibrated neutral baseline and are sensitive to lighting, glasses, facial hair, head pose and camera angle. They are descriptive geometry, not emotion truth and **never** lie-detection evidence.
- **Video**: only frames sampled from locally loaded files are analysed; YouTube streams stay un-analysed (preview only). The Web Speech API depends on the browser (strongest in Chrome/Edge) and on audio being audible while playing; otherwise paste captions.
- **Claim list**: heuristic candidates meant to guide human fact-checking; absence from the list does not mean a statement is true, and inclusion does not mean it is false.

## Tests

```bash
cd truthlab
npm test             # node:test unit tests (metrics, dice vision, stats, transcript, claims, zip)
npm run build        # Vite production build
```

## License

MIT
