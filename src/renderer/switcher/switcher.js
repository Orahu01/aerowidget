// 切り替えボタン: デスクトップ上からレイアウトプリセット、または
// デスクトップアイコンのモードを切り替える (options.target で選ぶ)。
//
// シーンが「状況で自動」なら、こちらは「手で今すぐ」。
// いま当たっているものはボタンが光るので、どの構成にいるか一目で分かる。
'use strict';

let widget = null;
let osLocale = 'ja';
let appLang = 'auto';
let names = [];      // 表示する名前
let current = '';    // いま当たっているもの
let refreshGen = 0;
let applying = false;

// 何を切り替えるか。'icons' ならデスクトップアイコンのモード
function target() {
  return 'icons';   // 統合後はどちらのボタンもモードを切り替える
}
const SRC = {
  layout: { list: () => window.fw.listLayouts(), now: () => window.fw.currentLayout(),
            apply: (n) => window.fw.applyLayout(n) },
  icons:  { list: () => window.fw.listIconModes(), now: () => window.fw.currentIconMode(),
            apply: (n) => window.fw.applyIconMode(n) },
};

const card = document.getElementById('card');
const buttons = document.getElementById('buttons');

function en() {
  if (appLang === 'en') return true;
  if (appLang === 'ja') return false;
  return !(osLocale || 'ja').toLowerCase().startsWith('ja');
}

function applyStyle() {
  if (!widget) return;
  const o = widget.options || {};
  document.body.classList.toggle('vertical', !!o.vertical);
  card.style.setProperty('--bg', String(o.bgOpacity ?? 0.55));
  card.style.setProperty('--fg', widget.color || '#dfe2e8');
  card.style.setProperty('--accent', o.accent || '#e3a94f');
  const safeFont = String(widget.font || '').replace(/["\\]/g, '');
  card.style.fontFamily = `"${safeFont}", "Segoe UI", "Yu Gothic UI", sans-serif`;
  card.style.fontSize = Math.max(9, widget.size || 13) + 'px';
  card.style.fontWeight = String(widget.weight || 500);
  card.style.letterSpacing = (widget.letterSpacing ?? 1) + 'px';
  card.style.opacity = String(widget.opacity ?? 1);
}

function render() {
  buttons.innerHTML = '';
  if (!names.length) {
    const p = document.createElement('div');
    p.id = 'empty';
    p.textContent = target() === 'icons'
      ? (en() ? 'Create an icon mode first' : '先にアイコンのモードを作ってください')
      : (en() ? 'Save a layout preset first' : '先にレイアウトを保存してください');
    buttons.appendChild(p);
    return;
  }
  for (const name of names) {
    const b = document.createElement('button');
    b.textContent = name;
    b.title = name;
    if (name === current) b.classList.add('active');
    b.addEventListener('click', async () => {
      if (name === current || applying) return;
      applying = true;
      try {
        const ok = await SRC[target()].apply(name);
        if (ok) { current = name; render(); }
      } finally {
        applying = false;
      }
    });
    buttons.appendChild(b);
  }
}

// options.items が指定されていればその順で、無ければ保存済み全部
async function refresh() {
  const gen = ++refreshGen;
  try {
    const src = SRC[target()];
    const all = (await src.list()) || [];
    if (gen !== refreshGen) return;
    const want = ((widget && widget.options && widget.options.items) || [])
      .map(s => String(s || '').trim()).filter(Boolean);
    names = want.length ? want.filter(n => all.includes(n)) : all;
    const now = (await src.now()) || '';
    if (gen !== refreshGen) return;
    current = now;
    render();
  } catch (_) {}
}

window.fw.onWidget((w) => { widget = w; applyStyle(); refresh(); });
window.fw.onConfig((env) => {
  if (env.osLocale) osLocale = env.osLocale;
  appLang = ((env.config || {}).settings || {}).language || 'auto';
  const w = ((env.config || {}).widgets || []).find(x => x.id === window.fw.id);
  if (w) {
    widget = w;
    applyStyle();
  }
  // レイアウトの増減や、シーンによる切り替えにも追従する
  refresh();
});

async function injectFonts() {
  try {
    document.getElementById('gfonts').textContent = await window.fw.getFontsCss();
  } catch (_) {}
}
window.fw.onFontsChanged(() => injectFonts());

(async () => {
  // getState() は {widget, fontsCss, osLocale, ...} をそのまま返す
  try {
    const st = await window.fw.getState();
    if (st) {
      osLocale = st.osLocale || osLocale;
      if (st.language) appLang = st.language;
      if (st.widget) widget = st.widget;
      document.getElementById('gfonts').textContent = st.fontsCss || '';
    }
  } catch (_) {}
  applyStyle();
  await refresh();
})();
