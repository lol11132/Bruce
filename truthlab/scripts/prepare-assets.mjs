#!/usr/bin/env node
// Copies the MediaPipe Tasks Vision WASM runtime out of node_modules into public/
// so the built app is fully self-hosted (no third-party CDN needed at runtime).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WASM_SRC = path.join(ROOT, 'node_modules', '@mediapipe', 'tasks-vision', 'wasm');
const WASM_DEST = path.join(ROOT, 'public', 'mediapipe', 'wasm');

const REQUIRED = [
  ['public/models/face_landmarker.task', 'Face landmark model (MediaPipe)'],
  ['public/vendor/opencv.js', 'OpenCV.js runtime (dice scanner)'],
  ['public/samples/portrait.jpg', 'Sample portrait for the demo feed'],
];

function fail(msg) {
  console.error(`[prepare-assets] ${msg}`);
  process.exitCode = 1;
}

if (!fs.existsSync(WASM_SRC)) {
  fail(`MediaPipe wasm directory missing: ${WASM_SRC}. Run "npm install" first.`);
} else {
  fs.mkdirSync(WASM_DEST, { recursive: true });
  let copied = 0;
  for (const name of fs.readdirSync(WASM_SRC)) {
    const src = path.join(WASM_SRC, name);
    const dest = path.join(WASM_DEST, name);
    const srcStat = fs.statSync(src);
    if (!srcStat.isFile()) continue;
    if (fs.existsSync(dest) && fs.statSync(dest).size === srcStat.size) continue;
    fs.copyFileSync(src, dest);
    copied += 1;
  }
  console.log(`[prepare-assets] MediaPipe wasm ready (${copied} file(s) refreshed) -> public/mediapipe/wasm`);
}

for (const [rel, label] of REQUIRED) {
  const abs = path.join(ROOT, rel);
  if (!fs.existsSync(abs)) {
    fail(`Missing asset: ${rel} (${label})`);
  }
}
