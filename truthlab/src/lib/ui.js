// 0X_DENS TruthLab — small DOM/UI helpers shared across modules.

export const $ = (id) => document.getElementById(id);

/** Resolve a bundled public/ asset relative to the document (works under any base path). */
export const assetUrl = (rel) => new URL(rel, document.baseURI).href;

export function setChip(el, text, kind = 'idle') {
  if (!el) return;
  el.className = `chip chip-${kind}`;
  el.textContent = text;
}

export function setBadge(el, text, kind = 'ok') {
  if (!el) return;
  el.className = `stage-badge${kind === 'warn' ? ' is-warn' : kind === 'bad' ? ' is-bad' : ''}`;
  el.textContent = text;
}

export function setText(id, text) {
  const el = typeof id === 'string' ? $(id) : id;
  if (el) el.textContent = text;
}

export function showError(el, title, message) {
  if (!el) return;
  const strong = document.createElement('strong');
  strong.textContent = title;
  const p = document.createElement('p');
  p.textContent = message;
  el.replaceChildren(strong, p);
  el.hidden = false;
}

export function clearError(el) {
  if (!el) return;
  el.hidden = true;
  el.replaceChildren();
}

export function toast(message, type = 'info') {
  const host = $('toasts');
  if (!host) return;
  const node = document.createElement('div');
  node.className = `toast${type === 'error' ? ' is-error' : ''}`;
  node.textContent = message;
  host.appendChild(node);
  setTimeout(() => {
    node.style.opacity = '0';
    node.style.transform = 'translateY(8px)';
    node.style.transition = 'opacity .3s ease, transform .3s ease';
    setTimeout(() => node.remove(), 320);
  }, 4200);
}

export function setStatus(text, kind = 'idle') {
  setChip($('systemStatus'), text, kind);
}

export function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export function round(v, digits = 1) {
  if (!Number.isFinite(v)) return 0;
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

export function setMeter(el, fraction) {
  if (!el) return;
  el.style.width = `${clamp(fraction, 0, 1) * 100}%`;
}

/** Render labelled horizontal bars into a host element. items: [{label,value(0..1),note,top}] */
export function renderBars(host, items, { format = (v) => `${Math.round(v * 100)}%`, trackAfter = true } = {}) {
  if (!host) return;
  host.replaceChildren();
  for (const item of items) {
    const row = document.createElement('div');
    row.className = `bar-row${item.top ? ' is-top' : ''}`;
    const label = document.createElement('span');
    label.className = 'bar-label';
    label.textContent = item.label;
    const track = document.createElement('span');
    track.className = 'bar-track';
    if (item.marker !== undefined) track.style.setProperty('--marker', String(item.marker));
    const fill = document.createElement('i');
    fill.style.width = `${clamp(item.value, 0, 1) * 100}%`;
    if (item.color) fill.style.background = item.color;
    track.appendChild(fill);
    const val = document.createElement('span');
    val.className = 'bar-val';
    val.textContent = format(item.value, item);
    row.append(label, track, val);
    host.appendChild(row);
    if (item.note) {
      const note = document.createElement('span');
      note.className = 'bar-note';
      note.textContent = item.note;
      host.appendChild(note);
    }
  }
  if (!trackAfter) host.classList.add('no-track');
}

export function downloadBlob(filename, blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function downloadText(filename, text, mime = 'text/plain;charset=utf-8') {
  downloadBlob(filename, new Blob([text], { type: mime }));
}

export function downloadJson(filename, data) {
  downloadText(filename, `${JSON.stringify(data, null, 2)}\n`, 'application/json');
}

export function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '--:--';
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
}

export function timestampSlug(date = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`;
}

export function escapeXml(value) {
  return String(value ?? '').replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]);
}
