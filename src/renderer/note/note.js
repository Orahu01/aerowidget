// メモウィジェット (デスクトップ上で直接書ける付箋)
'use strict';

let widget = null;
let saveTimer = null;
let dirty = false;
let appLang = 'auto';

const card = document.getElementById('card');
const titleEl = document.getElementById('title');
const textEl = document.getElementById('text');

function en() {
  if (appLang === 'en') return true;
  if (appLang === 'ja') return false;
  return !(osLocale || 'ja').toLowerCase().startsWith('ja');
}
let osLocale = 'ja';

function applyStyle() {
  if (!widget) return;
  textEl.placeholder = en() ? 'Write a note…' : 'ここにメモを書けます…';
  const o = widget.options || {};
  card.style.background = `rgba(13, 16, 22, ${o.bgOpacity ?? 0.6})`;
  card.style.color = widget.color || '#e6e7ea';
  const safeFont = String(widget.font || '').replace(/["\\]/g, '');
  card.style.fontFamily = `"${safeFont}", "Segoe UI", "Yu Gothic UI", sans-serif`;
  textEl.style.fontSize = Math.max(10, widget.size || 14) + 'px';
  titleEl.textContent = o.title || '';
  // 入力中や未送信の編集がある間は上書きしない
  if (!dirty && !saveTimer && document.activeElement !== textEl && textEl.value !== (o.text || '')) {
    textEl.value = o.text || '';
  }
}

function flushNote() {
  if (!dirty && !saveTimer) return;
  clearTimeout(saveTimer);
  saveTimer = null;
  dirty = false;
  window.fw.save({ text: textEl.value });
}

textEl.addEventListener('input', () => {
  dirty = true;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    dirty = false;
    window.fw.save({ text: textEl.value });
  }, 600);
});
textEl.addEventListener('blur', flushNote);
window.addEventListener('beforeunload', flushNote);
window.addEventListener('pagehide', flushNote);

async function injectFonts() {
  try {
    document.getElementById('gfonts').textContent = await window.fw.getFontsCss();
  } catch (_) {}
}

window.fw.onWidget((w) => { widget = w; applyStyle(); });
window.fw.onConfig((env) => {
  if (env.osLocale) osLocale = env.osLocale;
  appLang = ((env.config || {}).settings || {}).language || 'auto';
  const w = ((env.config || {}).widgets || []).find(x => x.id === window.fw.id);
  if (w) { widget = w; applyStyle(); }
});
window.fw.onFontsChanged(() => injectFonts());

(async () => {
  try {
    const st = await window.fw.getState();
    if (st) {
      if (st.osLocale) osLocale = st.osLocale;
      if (st.language) appLang = st.language;
      widget = st.widget;
      document.getElementById('gfonts').textContent = st.fontsCss || '';
      applyStyle();
    }
  } catch (_) {}
})();
