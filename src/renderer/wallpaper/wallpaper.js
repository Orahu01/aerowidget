// AeroWidget — 壁紙レンダラ (v2: マルチモニタ / 省電力 / ゾーン・ライン・フォルダ)
'use strict';

const DISPLAY = Number(new URLSearchParams(location.search).get('display') || 0);
const DISPLAY_ID = new URLSearchParams(location.search).get('did') || '';
const DISPLAY_KEY = new URLSearchParams(location.search).get('dkey') || '';
// 同じレンダラを「壁紙」と「呼び出せるダッシュボード」の両方で使う。
// 違いは暗幕・閉じる操作・編集不可の 3 点だけ。
const OVERLAY = new URLSearchParams(location.search).get('overlay') === '1';

const PRESETS = {
  aurora: `radial-gradient(45% 60% at 18% 82%, rgba(56,110,240,.55), transparent 65%),
           radial-gradient(50% 55% at 82% 20%, rgba(20,190,180,.40), transparent 65%),
           radial-gradient(55% 65% at 70% 85%, rgba(120,80,220,.45), transparent 65%),
           linear-gradient(155deg, #070b18, #0b1228 55%, #081120)`,
  sunset: `radial-gradient(50% 60% at 20% 85%, rgba(255,120,90,.50), transparent 65%),
           radial-gradient(55% 60% at 80% 25%, rgba(255,180,90,.35), transparent 60%),
           radial-gradient(60% 70% at 65% 80%, rgba(190,70,140,.40), transparent 65%),
           linear-gradient(155deg, #190f1e, #2a1226 55%, #190c18)`,
  midnight: `radial-gradient(60% 80% at 70% 20%, rgba(40,70,160,.28), transparent 65%),
             radial-gradient(50% 60% at 20% 80%, rgba(30,50,110,.22), transparent 65%),
             linear-gradient(170deg, #05070d, #090d1a 60%, #05070d)`,
  sakura: `radial-gradient(50% 60% at 22% 80%, rgba(240,120,170,.38), transparent 65%),
           radial-gradient(55% 60% at 80% 22%, rgba(200,140,240,.30), transparent 62%),
           radial-gradient(60% 70% at 70% 85%, rgba(255,170,190,.25), transparent 65%),
           linear-gradient(155deg, #1c1220, #2a1626 55%, #1b1020)`,
  forest: `radial-gradient(50% 60% at 20% 82%, rgba(30,160,120,.35), transparent 65%),
           radial-gradient(55% 60% at 82% 22%, rgba(90,180,90,.22), transparent 62%),
           radial-gradient(60% 70% at 68% 85%, rgba(20,110,110,.35), transparent 65%),
           linear-gradient(155deg, #08120e, #0c1c16 55%, #081410)`,
  mono: `radial-gradient(60% 75% at 30% 25%, rgba(255,255,255,.06), transparent 60%),
         linear-gradient(160deg, #101014, #16161c 55%, #0e0e12)`,
};

const WEEK_JA = ['日', '月', '火', '水', '木', '金', '土'];

let config = null;
let baseCfg = null;   // env.base — 重ねで隠れていても編集中は触れるようにするため
let systemWallpaper = '';
let onlineWallpaper = null;    // {source, file} — オンライン壁紙の実体
const weatherMap = new Map();  // "lat,lon" -> 天気+予報データ
let hwData = null;
let mediaData = null;          // 再生中メディア (SMTC)
const rssData = new Map();     // url -> { items, error }
const tickerData = new Map();  // symbol -> { price, changePct, ... }
const hwHist = new Map();      // metric -> number[] (スパークライン用)
let disksData = [];
let netinfoData = null;
const pingHist = [];           // ネット遅延の履歴 (グラフ用)
const icsData = new Map();     // url -> { events, error }
let batteryData = null;        // { level, charging }
let editing = false;
let paused = false;
let mediaKey = '';
let tickTimer = null;
let slideTimer = null;
let slideIdx = 0;
const widgetEls = new Map();   // id -> { el, lastHtml }

let osLocale = 'ja';

function uiEn() {
  const l = (config && config.settings && config.settings.language) || 'auto';
  if (l === 'en') return true;
  if (l === 'ja') return false;
  return !(osLocale || 'ja').toLowerCase().startsWith('ja');
}

const EDIT_EN = {
  'ドラッグで移動 ・ ホイールでサイズ ・ <b>Ctrl+クリック</b>で複数選択 ・ <b>Ctrl+Z</b>取り消し ・ <b>Ctrl+D</b>複製 ・ 右クリックでロック':
    'Drag to move ・ Wheel to resize ・ <b>Ctrl+Click</b> multi-select ・ <b>Ctrl+Z</b> undo ・ <b>Ctrl+D</b> duplicate ・ Right-click to lock',
  '保存して完了': 'Save & finish',
  'アイコンを隠す': 'Hide icons',
  'アイコンを表示': 'Show icons',
};

function applyEditI18n() {
  const en = uiEn();
  const hint = document.querySelector('.edit-hint');
  if (hint) {
    if (!hint.dataset.ja) hint.dataset.ja = hint.innerHTML;
    hint.innerHTML = en ? EDIT_EN[hint.dataset.ja] || hint.dataset.ja : hint.dataset.ja;
  }
  const done = document.getElementById('edit-done');
  if (done) done.textContent = en ? EDIT_EN['保存して完了'] : '保存して完了';
}

function wkey(o) {
  return `${(+o.lat).toFixed(3)},${(+o.lon).toFixed(3)}`;
}

const $ = (s) => document.querySelector(s);
const mediaBox = $('#media');
const dimBox = $('#dim');
const widgetsBox = $('#widgets');
const guideV = $('#guide-v');
const guideH = $('#guide-h');
const sizeBadge = $('#size-badge');

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function fileUrl(p) {
  return 'file:///' + encodeURI(String(p).replace(/\\/g, '/')).replace(/#/g, '%23');
}

function hexA(hex, a) {
  const m = /^#?([0-9a-f]{6})/i.exec(hex || '#ffffff');
  const n = parseInt(m ? m[1] : 'ffffff', 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

function myWallpaper() {
  if (!config) return null;
  const w = config.wallpapers || {};
  return (w.byDisplay || {})[String(DISPLAY)] || w.default || { type: 'preset', value: 'aurora', dim: 0, blur: 0 };
}

// このウィジェットが、この画面の担当か。
// 鍵 (機種名+解像度。再起動で変わらない) を最優先。
// 鍵が無ければ番号で判定する。displayId は再起動で変わるため単独では使わない
function mine(w) {
  if (w.displayKey) return w.displayKey === DISPLAY_KEY;
  return (w.display || 0) === DISPLAY;
}

// 編集中は土台 (env.base) を見る。モードの重ねで隠れているだけのウィジェットや
// 追加した直後でどのモードの一覧にもまだ入っていないウィジェットも、
// 位置編集の対象にできないと「追加したのに触れない」ことになる。
// 描画 (myWidgets) だけでなく、当たり判定 (findWidget) ・ドラッグ対象・選択・
// undo もすべてここを通す。片方だけ土台を見て、もう片方が重ねを見ていると、
// 「見えているものを掴んだつもりが違うオブジェクトを動かしていた」事故になる —
// 実際に、重ねが効いている間に undo すると編集内容ごと消える形で起きていた
function widgetSrc() {
  return ((editing && baseCfg) ? baseCfg : config) || { widgets: [] };
}

function myWidgets() {
  return (widgetSrc().widgets || []).filter(w => !w.off && mine(w));
}

function customCss(v) {
  const colors = (v && v.colors && v.colors.length) ? v.colors : ['#223', '#112'];
  if (v.kind === 'solid' || colors.length === 1) return colors[0];
  if (v.kind === 'radial') {
    return `radial-gradient(120% 120% at 25% 20%, ${colors.join(', ')})`;
  }
  return `linear-gradient(${v.angle ?? 135}deg, ${colors.join(', ')})`;
}

// フォルダウィジェットの寸法 (main 側と同じ式)
function folderDims(o) {
  const n = Math.max(1, (o.items || []).length);
  const cols = o.columns > 0 ? o.columns : Math.min(4, Math.max(1, Math.ceil(Math.sqrt(n))));
  const rows = Math.ceil(n / cols);
  const icon = o.iconSize || 34;
  const labels = o.showLabels !== false;
  const cellW = Math.max(58, icon + 30);
  const cellH = icon + (labels ? 34 : 12);
  return { cols, rows, w: 20 + cols * cellW, h: 16 + (o.title ? 28 : 0) + rows * cellH };
}

// ---------------------------------------------------------------- 背景
function mediaFilter(wp, el) {
  const parts = [];
  if (wp.bright > 0) parts.push(`brightness(${1 + wp.bright / 100})`);
  if (wp.blur > 0) parts.push(`blur(${wp.blur}px)`);
  el.style.filter = parts.join(' ');
  if (wp.blur > 0 && el.tagName !== 'DIV') el.style.transform = 'scale(1.06)';
}

// スライドショー: 2 枚の img をクロスフェードで入れ替える。
// フォルダ指定 (dir) の場合は都度スキャンし、シャッフルにも対応。
async function resolveSlides(v) {
  let files = v.files || [];
  if (v.dir) {
    try { files = await window.wall.listSlides(v.dir); } catch (_) {}
  }
  if (v.shuffle) {
    files = [...files];
    for (let i = files.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [files[i], files[j]] = [files[j], files[i]];
    }
  }
  return files;
}

let slideGen = 0;
async function startSlideshow(box, wp) {
  clearTimeout(slideTimer);
  const myGen = ++slideGen;
  const v = wp.value || {};
  let files = await resolveSlides(v);
  if (myGen !== slideGen || !files.length || !box.isConnected) return;
  const imgs = box.querySelectorAll('img');
  let active = 0;
  slideIdx = slideIdx % files.length;
  imgs[0].src = fileUrl(files[slideIdx]);
  imgs[0].classList.add('on');

  const advance = async () => {
    if (myGen !== slideGen || !box.isConnected) return; // 壁紙が切り替わったら終了
    if (!paused && files.length > 1) {
      slideIdx = (slideIdx + 1) % files.length;
      if (slideIdx === 0) {
        // 一巡したらフォルダを再スキャン (追加・削除に追従)
        const nextFiles = await resolveSlides(v);
        if (myGen !== slideGen || !box.isConnected) return;
        if (nextFiles.length) files = nextFiles;
        else { files = []; return; }
      }
      const next = imgs[1 - active];
      const cur = imgs[active];
      next.src = fileUrl(files[slideIdx % files.length]);
      const show = () => {
        if (myGen !== slideGen || !box.isConnected) return;
        next.classList.add('on');
        if (v.fade === false) cur.classList.remove('on');
        else setTimeout(() => cur.classList.remove('on'), 60);
        active = 1 - active;
      };
      next.onerror = () => {
        // 破損画像は飛ばして次のタイマーへ
        next.onload = null;
      };
      if (next.complete && next.naturalWidth > 0) show();
      else next.onload = show;
    }
    if (myGen === slideGen && box.isConnected) {
      slideTimer = setTimeout(advance, Math.max(1, v.intervalMin || 5) * 60 * 1000);
    }
  };
  slideTimer = setTimeout(advance, Math.max(1, v.intervalMin || 5) * 60 * 1000);
}

function renderMedia() {
  const wp = myWallpaper();
  if (!wp) return;
  const npArt = wp.type === 'nowplaying' ? (mediaData && mediaData.art) || '' : '';
  const onlineFile = wp.type === 'online' && onlineWallpaper ? onlineWallpaper.file + '@' + onlineWallpaper.fetchedAt : '';
  const key = JSON.stringify([wp.type, wp.value, wp.blur, wp.bright, wp.animate,
    wp.type === 'system' ? systemWallpaper : '', onlineFile, npArt.length ? npArt.length + npArt.slice(-32) : 0]);
  if (key !== mediaKey) {
    mediaKey = key;
    clearTimeout(slideTimer);
    slideGen++;
    for (const oldVid of mediaBox.querySelectorAll('video')) {
      try { oldVid.pause(); oldVid.removeAttribute('src'); oldVid.load(); } catch (_) {}
    }
    mediaBox.innerHTML = '';
    let el = null;
    if (wp.type === 'image' || (wp.type === 'system' && systemWallpaper)) {
      el = document.createElement('img');
      el.src = fileUrl(wp.type === 'system' ? systemWallpaper : wp.value);
    } else if (wp.type === 'online') {
      el = document.createElement('img');
      if (onlineWallpaper && onlineWallpaper.file) el.src = fileUrl(onlineWallpaper.file) + '?t=' + onlineWallpaper.fetchedAt;
      else { el = document.createElement('div'); el.className = 'preset-bg'; el.style.background = PRESETS.midnight; }
    } else if (wp.type === 'video') {
      el = document.createElement('video');
      el.src = fileUrl(wp.value);
      el.autoplay = !paused; el.loop = true; el.muted = true; el.playsInline = true;
      if (paused) el.pause();
    } else if (wp.type === 'slideshow') {
      el = document.createElement('div');
      el.className = 'slide-box';
      el.innerHTML = '<img class="slide" draggable="false"><img class="slide" draggable="false">';
      startSlideshow(el, wp);
    } else if (wp.type === 'nowplaying') {
      el = document.createElement('div');
      el.className = 'np-bg';
      if (npArt) {
        const img = document.createElement('img');
        img.src = npArt;
        el.appendChild(img);
      } else {
        el.style.background = PRESETS.midnight;
      }
    } else if (wp.type === 'color') {
      el = document.createElement('div');
      el.className = 'preset-bg';
      el.style.background = wp.value;
    } else if (wp.type === 'custom') {
      el = document.createElement('div');
      el.className = 'preset-bg';
      el.style.background = customCss(wp.value || {});
      if (wp.animate) el.classList.add('anim');
    } else {
      el = document.createElement('div');
      el.className = 'preset-bg';
      el.style.background = PRESETS[wp.value] || PRESETS.aurora;
      if (wp.animate) el.classList.add('anim');
    }
    mediaFilter(wp, el);
    mediaBox.appendChild(el);
  }
  dimBox.style.opacity = (wp.dim || 0) / 100;
  // 視差が無効なら transform を確実に外す
  if (!wp.parallax) mediaBox.style.transform = '';
}

// ---------------------------------------------------------------- 視差効果
let parX = 0, parY = 0, parTX = 0, parTY = 0, parRaf = 0;

function parStep() {
  parRaf = 0;
  parX += (parTX - parX) * 0.1;
  parY += (parTY - parY) * 0.1;
  const amp = 16;
  mediaBox.style.transform = `scale(1.035) translate(${(-parX * amp).toFixed(1)}px, ${(-parY * amp).toFixed(1)}px)`;
  if (Math.abs(parTX - parX) + Math.abs(parTY - parY) > 0.003) {
    parRaf = requestAnimationFrame(parStep);
  }
}

window.wall.onCursor(({ x, y }) => {
  if (!config || editing || paused) return;
  const wp = myWallpaper();
  if (!wp || !wp.parallax) return;
  parTX = x;
  parTY = y;
  if (!parRaf) parRaf = requestAnimationFrame(parStep);
});

// ---------------------------------------------------------------- ウィジェット内容
// 数字を 1 桁ずつ固定幅の枠に入れる。プロポーショナルフォントでも
// 秒の更新のたびに時計全体がガタガタ動かなくなる (幅は常に一定)
function digitFix(escaped) {
  return escaped.replace(/\d/g, (d) => `<span class="d">${d}</span>`);
}

function clockHtml(o) {
  const d = new Date();
  let h = d.getHours();
  let ampm = '';
  if (o.hour12) { ampm = h < 12 ? 'AM' : 'PM'; h = h % 12 || 12; }
  let t = (o.hour12 ? String(h) : String(h).padStart(2, '0')) + ':' + String(d.getMinutes()).padStart(2, '0');
  if (o.showSeconds) t += ':' + String(d.getSeconds()).padStart(2, '0');
  return digitFix(esc(t)) + (o.hour12 && o.showAmPm ? `<span class="ampm">${ampm}</span>` : '');
}

function dateHtml(o) {
  const d = new Date();
  const y = d.getFullYear(), m = d.getMonth() + 1, day = d.getDate(), w = d.getDay();
  switch (o.style) {
    case 'ja-md': return esc(`${m}月${day}日 (${WEEK_JA[w]})`);
    case 'slash': return esc(`${y}/${String(m).padStart(2, '0')}/${String(day).padStart(2, '0')}`);
    case 'iso': return esc(`${y}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`);
    case 'en-long': return esc(d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' }));
    case 'en-md': return esc(d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }));
    default: return esc(`${y}年${m}月${day}日 ${WEEK_JA[w]}曜日`);
  }
}

function weatherHtml(o) {
  const w = (o.lat != null && o.lon != null) ? weatherMap.get(wkey(o)) : null;
  if (!w || w.temp == null) return `<span class="wicon">🌡️</span> ─<div class="sub">${esc(o.city || '')} 取得中…</div>`;
  let html = '';
  html += (o.showIcon !== false ? `<span class="wicon">${esc(w.emoji)}</span> ` : '') + `${esc(w.temp)}°`;
  const sub = [];
  if (o.showCity !== false && w.city) sub.push(esc(w.city));
  if (o.showDesc !== false && w.desc) sub.push(esc(w.desc));
  if (sub.length) html += `<div class="sub">${sub.join(' ・ ')}</div>`;
  if (o.showHiLow && w.hi != null) html += `<div class="tiny">↑${esc(w.hi)}°　↓${esc(w.lo)}°</div>`;
  return html;
}

// 値を固定幅で整形する (white-space: pre 前提)。
// 数値の桁数が変わっても行の幅が動かないので、表示がガタつかない
const padV = (v, n) => String(v == null ? '--' : v).padStart(n, ' ');

function fmtRate(x) {
  if (x == null) return '   -- KB/s';
  if (x >= 1) return (x >= 100 ? x.toFixed(0) : x.toFixed(1)).padStart(5, ' ') + ' MB/s';
  return String(Math.round(x * 1024)).padStart(5, ' ') + ' KB/s';
}

// 温度をしきい値で色分けして描画する
function tempHtml(temp, warn) {
  if (temp == null) return '       ';
  const s = `  ${padV(temp, 3)}°C`;
  return temp >= warn ? `<span class="hw-hot">${s}</span>` : s;
}

function statsHtml(o) {
  const d = hwData;
  if (!d || !d.ok) return '<span class="row">HWモニタ待機中…</span>';
  const temps = o.showTemps !== false;
  const warn = +o.tempWarn > 0 ? +o.tempWarn : 85;
  const spark = (k) => (o.showGraph ? `<canvas class="hw-spark" data-k="${k}"></canvas>` : '');
  const rows = [];
  if (o.showCpu !== false && d.cpu) {
    let s = `CPU ${padV(d.cpu.load, 3)}%`;
    if (temps) s += tempHtml(d.cpu.temp, warn);
    rows.push(s + spark('cpu'));
  }
  if (o.showGpu !== false && d.gpu && (d.gpu.load != null || d.gpu.temp != null)) {
    let s = `GPU ${padV(d.gpu.load, 3)}%`;
    if (temps) s += tempHtml(d.gpu.temp, warn);
    rows.push(s + spark('gpu'));
  }
  if (o.showMem !== false && d.mem) {
    let s = `MEM ${padV(d.mem.load, 3)}%`;
    if (!o.compact && typeof d.mem.usedGb === 'number' && d.mem.totalGb) {
      s += `  ${padV(d.mem.usedGb.toFixed(1), 5)}/${d.mem.totalGb}GB`;
    }
    rows.push(s + spark('mem'));
  }
  if (o.showDrives && d.drives) {
    for (const dr of d.drives) {
      const name = String(dr.name || 'Drive').slice(0, 14).padEnd(14, ' ');
      rows.push(`SSD ${esc(name)}${dr.temp != null ? tempHtml(dr.temp, warn) : '      '}${dr.used != null ? ` ${padV(dr.used, 3)}%` : ''}`);
    }
  }
  if (o.showNet && d.net) {
    rows.push(`NET ↓${fmtRate(d.net.down)}  ↑${fmtRate(d.net.up)}`);
  }
  if (!rows.length) return '';
  if (o.compact) return `<span class="row">${rows.map(r => r.replace(/ +$/, '')).join('　')}</span>`;
  return rows.map(r => `<span class="row">${r}</span>`).join('');
}

// スパークライン履歴の蓄積 (hw 更新ごとに 1 点、最大 90 点 = 約 3 分)
function pushHist(k, v) {
  if (v == null) return;
  const a = hwHist.get(k) || [];
  a.push(v);
  if (a.length > 90) a.shift();
  hwHist.set(k, a);
}

function drawSparks(root, w) {
  const canvases = root.querySelectorAll('.hw-spark');
  if (!canvases.length) return;
  const cw = Math.round(Math.min(220, Math.max(60, w.size * 5)));
  const ch = Math.round(Math.max(10, w.size * 0.85));
  for (const cv of canvases) {
    const data = hwHist.get(cv.dataset.k) || [];
    if (cv.width !== cw) cv.width = cw;
    if (cv.height !== ch) cv.height = ch;
    const ctx = cv.getContext('2d');
    ctx.clearRect(0, 0, cw, ch);
    if (data.length < 2) continue;
    ctx.beginPath();
    const n = data.length;
    for (let i = 0; i < n; i++) {
      const x = (i / (90 - 1)) * cw;
      const y = ch - 1 - (Math.min(100, Math.max(0, data[i])) / 100) * (ch - 2);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = hexA(w.color, 0.85);
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.lineTo(((n - 1) / 89) * cw, ch);
    ctx.lineTo(0, ch);
    ctx.closePath();
    ctx.fillStyle = hexA(w.color, 0.14);
    ctx.fill();
  }
}

function zoneHtml(o) {
  const pos = ['tl', 'tr', 'bl', 'br'].includes(o.labelPos) ? o.labelPos : 'tl';
  let html = '';
  if (o.label) html += `<span class="zone-label pos-${pos}">${esc(o.label)}</span>`;
  html += '<div class="rs-handle"></div>';
  return html;
}

function folderPhHtml(w) {
  const o = w.options || {};
  const dims = folderDims(o);
  const icon = o.iconSize || 34;
  let cells = '';
  for (const it of (o.items || [])) {
    cells += `<div class="fph-cell" data-icon="${esc(it.path)}" style="width:${icon}px;height:${icon}px"></div>`;
  }
  if (!(o.items || []).length) cells = `<div class="fph-cell" style="width:${icon}px;height:${icon}px"></div>`;
  return (o.title ? `<div class="fph-title">${esc(o.title)}</div>` : '')
    + `<div class="fph-grid" style="grid-template-columns: repeat(${dims.cols}, minmax(0, 1fr))">${cells}</div>`;
}

function imageHtml(o) {
  if (!o.path) return '<span class="img-empty">設定画面で画像を選択</span>';
  return `<img class="img-body" src="${esc(fileUrl(o.path))}" draggable="false">`;
}

function analogHtml(o) {
  return `<div class="an-face${o.showTicks !== false ? ' ticks' : ''}">`
    + '<div class="an-hand an-h"></div>'
    + '<div class="an-hand an-m"></div>'
    + (o.showSeconds !== false ? '<div class="an-hand an-s"></div>' : '')
    + '<div class="an-cap"></div></div>';
}

function updateAnalog(el, o) {
  const d = new Date();
  const s = d.getSeconds();
  const m = d.getMinutes() + s / 60;
  const h = (d.getHours() % 12) + m / 60;
  const set = (sel, deg) => {
    const hand = el.querySelector(sel);
    if (hand) hand.style.transform = `translateX(-50%) rotate(${deg}deg)`;
  };
  set('.an-h', h * 30);
  set('.an-m', m * 6);
  if (o.showSeconds !== false) set('.an-s', s * 6);
}

function calendarHtml(o) {
  const now = new Date();
  const y = now.getFullYear(), m = now.getMonth(), today = now.getDate();
  const first = new Date(y, m, 1);
  const daysIn = new Date(y, m + 1, 0).getDate();
  const start = first.getDay(); // 日曜はじまり
  let html = `<div class="cal-head">${y}年${m + 1}月</div><div class="cal-grid">`;
  if (o.showWeekdays !== false) {
    WEEK_JA.forEach((wd, i) => {
      const cls = o.sundayColor !== false ? (i === 0 ? ' sun' : i === 6 ? ' sat' : '') : '';
      html += `<span class="cal-wd${cls}">${wd}</span>`;
    });
  }
  for (let i = 0; i < start; i++) html += '<span class="cal-day empty"></span>';
  for (let d = 1; d <= daysIn; d++) {
    const dow = (start + d - 1) % 7;
    let cls = 'cal-day';
    if (d === today) cls += ' today';
    else if (o.sundayColor !== false) { if (dow === 0) cls += ' sun'; else if (dow === 6) cls += ' sat'; }
    html += `<span class="${cls}">${d}</span>`;
  }
  html += '</div>';
  return html;
}

function countdownHtml(o) {
  if (!o.date) return '<span class="sub">日付を設定してください</span>';
  const target = new Date(o.date + 'T00:00:00');
  if (isNaN(target)) return '<span class="sub">日付が不正です</span>';
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const days = Math.round((target - today) / 86400000);
  let main;
  if (days > 0) main = `あと <span class="cd-num">${days}</span> 日`;
  else if (days === 0) main = '<span class="cd-num">今日</span>';
  else if (o.showPast !== false) main = `<span class="cd-num">${-days}</span> 日経過`;
  else main = '終了';
  return (o.title ? `<div class="sub cd-title">${esc(o.title)}</div>` : '') + main;
}

function rssHtml(o) {
  const rec = rssData.get(o.url);
  if (!rec || !rec.items || !rec.items.length) {
    return `<span class="row sub">${rec && rec.error ? 'フィードを取得できません' : 'ニュース取得中…'}</span>`;
  }
  const items = rec.items;
  const rotate = +o.rotateSec > 0;
  if (rotate) {
    const idx = Math.floor(Date.now() / (o.rotateSec * 1000)) % items.length;
    return `<span class="row">・ ${esc(items[idx].title)}</span>`;
  }
  return items.slice(0, Math.max(1, o.count || 3))
    .map(it => `<span class="row">・ ${esc(it.title)}</span>`)
    .join('');
}

function fmtPrice(p) {
  if (typeof p !== 'number' || !Number.isFinite(p)) return '   --';
  if (p >= 1000) return Math.round(p).toLocaleString('en-US');
  if (p >= 100) return p.toFixed(1);
  return p.toFixed(2);
}

function tickerHtml(o) {
  const syms = String(o.symbols || '').split(',').map(s => s.trim()).filter(Boolean);
  if (!syms.length) return '<span class="row sub">銘柄を設定してください</span>';
  const width = Math.min(12, Math.max(4, ...syms.map(s => s.length)));
  const rows = syms.map(sym => {
    const d = tickerData.get(sym);
    const name = esc(sym.padEnd(width, ' '));
    if (!d || d.price == null) return `<span class="row">${name}  ${d && d.error ? '--' : '…'}</span>`;
    let chg = '';
    if (o.showChange !== false && typeof d.changePct === 'number' && Number.isFinite(d.changePct)) {
      const up = d.changePct >= 0;
      chg = `  <span class="${up ? 'tk-up' : 'tk-down'}">${up ? '▲' : '▼'}${Math.abs(d.changePct).toFixed(2)}%</span>`;
    }
    return `<span class="row">${name}  ${padV(fmtPrice(d.price), 9)}${chg}</span>`;
  });
  return rows.join('');
}

// ---------------------------------------------------------------- v5 の新ウィジェット
function forecastHtml(o) {
  const w = (o.lat != null && o.lon != null) ? weatherMap.get(wkey(o)) : null;
  if (!w || w.error) return '<span class="row sub">予報を取得中…</span>';
  const icons = o.showIcons !== false;
  if (o.mode === 'hourly') {
    if (!w.hourly || !w.hourly.length) return '<span class="row sub">予報を取得中…</span>';
    const cols = w.hourly.slice(0, Math.max(3, Math.min(6, o.count || 5))).map(h =>
      `<div class="fc-col"><span class="fc-h">${esc(h.h)}時</span>${icons ? `<span class="wicon">${esc(h.emoji)}</span>` : ''}<span class="fc-t">${esc(h.temp)}°</span></div>`);
    return `<div class="fc-row">${cols.join('')}</div>`;
  }
  if (!w.daily || !w.daily.length) return '<span class="row sub">予報を取得中…</span>';
  return w.daily.slice(0, Math.max(3, Math.min(7, o.count || 5))).map((d, i) =>
    `<span class="row">${i === 0 ? '今日' : esc(String(d.dow || '').padEnd(2, '　'))}　${icons ? `<span class="wicon">${esc(d.emoji)}</span>　` : ''}${padV(d.hi, 3)}° / ${padV(d.lo, 3)}°</span>`).join('');
}

function worldclockHtml(o) {
  const lines = String(o.zones || '').split('\n').map(s => s.trim()).filter(Boolean).slice(0, 8);
  if (!lines.length) return '<span class="row sub">タイムゾーンを設定してください</span>';
  const now = new Date();
  const rows = [];
  let labelW = 0;
  const parsed = lines.map(line => {
    const i = line.indexOf('=');
    const label = i > 0 ? line.slice(0, i).trim() : line;
    const tz = i > 0 ? line.slice(i + 1).trim() : line;
    labelW = Math.max(labelW, [...label].length);
    return { label, tz };
  });
  for (const { label, tz } of parsed) {
    try {
      const fmt = new Intl.DateTimeFormat('ja-JP', {
        timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: !!o.hour12,
        ...(o.showDate ? { month: 'numeric', day: 'numeric' } : {}),
      });
      rows.push(`<span class="row">${esc(label.padEnd(labelW, '　'))}　${esc(fmt.format(now))}</span>`);
    } catch (_) {
      rows.push(`<span class="row">${esc(label)}　<span class="sub">タイムゾーン不明</span></span>`);
    }
  }
  return rows.join('');
}

function batteryHtml(o) {
  const b = batteryData;
  if (!b) return '<span class="sub">バッテリー情報なし</span>';
  const pct = Math.max(0, Math.min(100, Math.round((Number(b.level) || 0) * 100)));
  const warn = pct <= (o.warnAt ?? 20) && !b.charging;
  let html = `<span class="${warn ? 'hw-hot' : ''}">${b.charging ? '⚡ ' : '🔋 '}${pct}%</span>`;
  if (o.showBar !== false) {
    html += `<div class="bat-bar"><div class="bat-fill${warn ? ' warn' : ''}" style="width:${pct}%"></div></div>`;
  }
  return html;
}

function diskHtml(o) {
  if (!disksData.length) return '<span class="row sub">ディスク情報を取得中…</span>';
  const filter = String(o.drives || '').split(',').map(s => s.trim().toUpperCase().replace(':', '')).filter(Boolean);
  const list = disksData.filter(d => !filter.length || filter.includes(d.letter));
  if (!list.length) return '<span class="row sub">対象ドライブなし</span>';
  return list.map(d => {
    const pct = Math.max(0, Math.min(100, Number(d.pct) || 0));
    const bar = o.showBar !== false
      ? `<span class="disk-bar"><span class="disk-fill${pct >= 90 ? ' warn' : ''}" style="width:${pct}%"></span></span>`
      : '';
    return `<span class="row">${esc(d.letter)}: ${bar} 空き ${padV(d.freeGb, 6)} / ${esc(d.totalGb)}GB</span>`;
  }).join('');
}

function netinfoHtml(o) {
  const n = netinfoData;
  if (!n) return '<span class="row sub">ネットワーク情報を取得中…</span>';
  const rows = [];
  if (o.showIp !== false) rows.push(`IP   ${esc(n.localIp || '--')}`);
  if (o.showSsid !== false && n.ssid) rows.push(`WiFi ${esc(n.ssid)}`);
  if (o.showPing !== false) {
    rows.push(`PING ${n.pingMs != null ? padV(n.pingMs, 4) + ' ms' : '  -- '}${o.showGraph ? '<canvas class="hw-spark" data-k="ping"></canvas>' : ''}`);
  }
  if (!rows.length) return '';
  return rows.map(r => `<span class="row">${r}</span>`).join('');
}

const ICS_WEEK = ['日', '月', '火', '水', '木', '金', '土'];

function icsHtml(o) {
  if (!o.url) return '<span class="row sub">カレンダーの URL を設定してください</span>';
  const rec = icsData.get(o.url);
  if (!rec) return '<span class="row sub">予定を取得中…</span>';
  if (rec.error && !(rec.events || []).length) return '<span class="row sub">予定を取得できません</span>';
  const events = (rec.events || []).filter(ev => ev.end >= Date.now() - 60000).slice(0, Math.max(1, o.count || 5));
  if (!events.length) return '<span class="row sub">直近の予定はありません</span>';
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const rows = [];
  let lastDay = '';
  for (const ev of events) {
    const d = new Date(ev.start);
    const dayDiff = Math.floor((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - today) / 86400000);
    const dayLabel = dayDiff === 0 ? '今日' : dayDiff === 1 ? '明日' : `${d.getMonth() + 1}/${d.getDate()}(${ICS_WEEK[d.getDay()]})`;
    if (dayLabel !== lastDay) {
      rows.push(`<span class="row ics-day">${dayLabel}</span>`);
      lastDay = dayLabel;
    }
    const time = ev.allDay || o.showTime === false
      ? '終日'
      : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    rows.push(`<span class="row"><span class="ics-time">${time}</span> ${esc(ev.title)}</span>`);
  }
  return rows.join('');
}

function visualizerHtml() {
  return '<canvas class="vis-canvas"></canvas>';
}

// メモ / タイマー / 音量 / 再生中の曲は別ウィンドウ実体。編集モード用のプレースホルダだけ描く
function interPhHtml(w, label) {
  const o = w.options || {};
  return `<div class="iph"><span class="iph-label">${esc(o.title || label)}</span></div>`;
}

function widgetHtml(w) {
  switch (w.type) {
    case 'clock': return clockHtml(w.options || {});
    case 'date': return dateHtml(w.options || {});
    case 'weather': return weatherHtml(w.options || {});
    case 'stats': return statsHtml(w.options || {});
    case 'text': return esc((w.options && w.options.text) || '').replace(/\n/g, '<br>');
    case 'zone': return zoneHtml(w.options || {});
    case 'line': return '<div class="rs-handle"></div>';
    case 'folder': return folderPhHtml(w);
    case 'image': return imageHtml(w.options || {});
    case 'analog': return analogHtml(w.options || {});
    case 'calendar': return calendarHtml(w.options || {});
    case 'countdown': return countdownHtml(w.options || {});
    case 'rss': return rssHtml(w.options || {});
    case 'ticker': return tickerHtml(w.options || {});
    case 'nowplaying': return interPhHtml(w, '再生中の曲');
    case 'note': return interPhHtml(w, 'メモ');
    case 'pomo': return interPhHtml(w, 'ポモドーロ');
    case 'volume': return interPhHtml(w, '音量');
    case 'todo': return interPhHtml(w, 'ToDo');
    case 'switcher': return interPhHtml(w, '切り替えボタン');
    case 'modeswitch': return interPhHtml(w, 'モード切替');
    case 'forecast': return forecastHtml(w.options || {});
    case 'worldclock': return worldclockHtml(w.options || {});
    case 'battery': return batteryHtml(w.options || {});
    case 'disk': return diskHtml(w.options || {});
    case 'netinfo': return netinfoHtml(w.options || {});
    case 'ics': return icsHtml(w.options || {});
    case 'visualizer': return visualizerHtml();
    default: return '';
  }
}

function applyWidgetStyle(el, w) {
  const o = w.options || {};
  const wasSelected = el.classList.contains('selected');
  const wasDragging = el.classList.contains('dragging');
  el.className = 'widget ' + w.type
    + (w.type === 'folder' ? ' folderph' : '')
    + (['note', 'pomo', 'volume', 'nowplaying', 'todo', 'switcher', 'modeswitch'].includes(w.type) ? ' interph' : '')
    + (w.locked ? ' locked' : '')
    + (w.type === 'line' && o.orient === 'v' ? ' vert' : '')
    + (wasSelected ? ' selected' : '')
    + (wasDragging ? ' dragging' : '');
  el.style.cssText = '';
  el.style.left = w.x + '%';
  el.style.top = w.y + '%';
  const safeFont = String(w.font || '').replace(/["\\]/g, '');
  el.style.fontFamily = `"${safeFont}", "Segoe UI", "Yu Gothic UI", sans-serif`;
  el.style.fontSize = w.size + 'px';
  el.style.fontWeight = w.weight;
  el.style.color = w.color;
  el.style.opacity = w.opacity;
  el.style.letterSpacing = w.letterSpacing + 'px';
  if (w.shadow === 'glow') {
    el.style.textShadow = `0 0 16px ${hexA(w.color, 0.85)}, 0 0 46px ${hexA(w.color, 0.45)}, 0 2px 10px rgba(0,0,0,.35)`;
  } else if (w.shadow === 'none') {
    el.style.textShadow = 'none';
  } else {
    el.style.textShadow = '0 2px 6px rgba(0,0,0,.5), 0 8px 32px rgba(0,0,0,.45)';
  }

  if (w.type === 'zone') {
    el.style.width = (o.w || 20) + '%';
    el.style.height = (o.h || 25) + '%';
    el.style.background = hexA(o.fill || '#4f8cff', o.fillOpacity ?? 0.08);
    el.style.border = `${o.borderWidth ?? 1.5}px ${o.borderStyle || 'dashed'} ${hexA(o.borderColor || '#7db4ff', o.borderOpacity ?? 0.55)}`;
    el.style.borderRadius = (o.radius ?? 16) + 'px';
  } else if (w.type === 'line') {
    const style = `${o.thick ?? 2}px ${o.style || 'solid'} ${w.color}`;
    if (o.orient === 'v') {
      el.style.height = (o.len || 25) + '%';
      el.style.width = '0px';
      el.style.borderLeft = style;
    } else {
      el.style.width = (o.len || 25) + '%';
      el.style.height = '0px';
      el.style.borderTop = style;
    }
  } else if (w.type === 'folder') {
    const dims = folderDims(o);
    el.style.width = dims.w + 'px';
    el.style.height = dims.h + 'px';
    el.style.background = `rgba(13, 16, 22, ${o.bgOpacity ?? 0.55})`;
    el.style.border = '1px solid rgba(255,255,255,0.12)';
    el.style.borderRadius = '14px';
  } else if (w.type === 'image') {
    el.style.width = (o.w || 18) + '%';
    el.style.borderRadius = (o.radius ?? 12) + 'px';
    el.style.overflow = 'hidden';
    el.style.lineHeight = '0';
    el.style.textShadow = 'none';
    if (w.shadow === 'glow') {
      el.style.boxShadow = `0 0 24px ${hexA(w.color, 0.55)}, 0 6px 24px rgba(0,0,0,.4)`;
    } else if (w.shadow === 'soft') {
      el.style.boxShadow = '0 8px 32px rgba(0,0,0,.45)';
    }
  } else if (w.type === 'analog') {
    el.style.width = el.style.height = w.size + 'px';
    el.style.setProperty('--anc', w.color);
    el.style.setProperty('--anc-dim', hexA(w.color, 0.35));
    const face = o.face === 'none' ? 'transparent'
      : o.face === 'light' ? `rgba(255,255,255,${o.faceOpacity ?? 0.25})`
        : `rgba(8,10,14,${o.faceOpacity ?? 0.25})`;
    el.style.setProperty('--anface', face);
  } else if (w.type === 'calendar') {
    if (o.bg !== false) {
      el.style.background = `rgba(8,10,14,${o.bgOpacity ?? 0.3})`;
      el.style.borderRadius = '12px';
      el.style.padding = '0.7em 0.9em';
    }
    el.style.setProperty('--cal-acc', o.accent || '#e3a94f');
  } else if (['note', 'pomo', 'volume', 'nowplaying', 'todo', 'switcher', 'modeswitch'].includes(w.type)) {
    const defs = { note: [240, 180], pomo: [210, 150], volume: [260, 120], nowplaying: [320, 96], todo: [250, 220], switcher: [300, 46], modeswitch: [300, 46] }[w.type];
    el.style.width = (o.w || defs[0]) + 'px';
    el.style.height = (o.h || defs[1]) + 'px';
    el.style.background = `rgba(13, 16, 22, ${o.bgOpacity ?? 0.6})`;
    el.style.border = '1px solid rgba(255,255,255,0.12)';
    el.style.borderRadius = '14px';
  } else if (['rss', 'ticker', 'disk', 'netinfo', 'worldclock', 'ics', 'forecast'].includes(w.type)) {
    el.style.textAlign = 'left';
  } else if (w.type === 'visualizer') {
    el.style.width = (o.wPct || 40) + '%';
    el.style.height = (o.hPx || 90) + 'px';
    el.style.textShadow = 'none';
  }
}

async function fillFolderIcons(root) {
  for (const cell of root.querySelectorAll('.fph-cell[data-icon]')) {
    const url = await window.wall.getIcon(cell.dataset.icon);
    if (url && !cell.querySelector('img')) {
      const img = document.createElement('img');
      img.src = url;
      cell.appendChild(img);
    }
  }
}

function renderWidgets() {
  widgetsBox.innerHTML = '';
  widgetEls.clear();
  for (const w of myWidgets()) {
    const el = document.createElement('div');
    el.dataset.id = w.id;
    applyWidgetStyle(el, w);
    const html = widgetHtml(w);
    el.innerHTML = html;
    widgetsBox.appendChild(el);
    widgetEls.set(w.id, { el, lastHtml: html });
    if ((w.type === 'stats' || w.type === 'netinfo') && (w.options || {}).showGraph) drawSparks(el, w);
    if (w.type === 'folder') fillFolderIcons(el);
  }
}

// 内容だけ更新 (DOM 再構築なし)。kinds を渡すとそのタイプのみ
function tick(kinds) {
  if (!config) return;
  for (const w of myWidgets()) {
    if (kinds && !kinds.includes(w.type)) continue;
    const rec = widgetEls.get(w.id);
    if (!rec) continue;
    // アナログ時計は針の transform だけ更新する (レイアウト計算なし)
    if (w.type === 'analog') { updateAnalog(rec.el, w.options || {}); continue; }
    const html = widgetHtml(w);
    if (html !== rec.lastHtml) {
      rec.lastHtml = html;
      rec.el.innerHTML = html;
      if (w.type === 'stats' || w.type === 'netinfo') drawSparks(rec.el, w);
      if (w.type === 'folder') fillFolderIcons(rec.el);
    } else if ((w.type === 'stats' || w.type === 'netinfo') && (w.options || {}).showGraph) {
      drawSparks(rec.el, w);
    }
  }
}

// 秒表示がある時だけ毎秒、それ以外は毎分しか起きない (省電力の要)
function scheduleTick() {
  clearTimeout(tickTimer);
  if (paused || !config) return;
  const needSec = myWidgets().some(w =>
    (w.type === 'clock' && w.options && w.options.showSeconds) ||
    (w.type === 'analog' && (!w.options || w.options.showSeconds !== false)) ||
    (w.type === 'rss' && w.options && +w.options.rotateSec > 0 && +w.options.rotateSec < 60));
  const now = Date.now();
  const delay = needSec ? (1000 - now % 1000) + 5 : (60000 - now % 60000) + 10;
  tickTimer = setTimeout(() => {
    tick(['clock', 'date', 'analog', 'calendar', 'countdown', 'rss', 'worldclock', 'ics']);
    scheduleTick();
  }, delay);
}

function renderAll() {
  if (!config) return;
  renderMedia();
  renderWidgets();
  tick();
  scheduleTick();
  visSync();
}

// ---------------------------------------------------------------- ビジュアライザー
// システム音声のループバックを解析して描く。再生中だけ 30fps、それ以外は完全停止。
let visAnalyser = null;
let visData = null;
let visTimer = null;
let visFailed = false;
let visFailedAt = 0;      // 失敗しても一定時間で取り直す (一度の失敗で永久停止しない)
let visStarting = false;
let visQuietSince = 0;    // 無音が続いている開始時刻
let visStream = null;     // 取り込み中のストリーム (出力切替時に停止して取り直す)
let visCtx = null;
let visGen = 0;           // 取り込み世代 (競合・停止後の上書き防止)
let visOutId = '';        // いまの既定出力デバイス id
let visRate = 48000;      // 取り込みのサンプリング周波数
let visBinMap = null;     // バー -> 担当ビン範囲 (本数や分解能が変わるまで使い回す)

function visWidgets() {
  return myWidgets().filter(w => w.type === 'visualizer');
}

// どれかのビジュアライザーが、いまの既定出力で動いてよいか。
// options.devices (デバイス id の配列) が空なら「どの出力でも動く」
function visAllowedNow() {
  const ws = visWidgets();
  if (!ws.length) return false;
  return ws.some(w => {
    const list = (w.options || {}).devices || [];
    return !list.length || !visOutId || list.includes(visOutId);
  });
}

function stopVisCapture() {
  visGen++;
  try { if (visStream) for (const t of visStream.getTracks()) t.stop(); } catch (_) {}
  try { if (visCtx) visCtx.close(); } catch (_) {}
  visStream = null;
  visCtx = null;
  visAnalyser = null;
  visData = null;
}

// 出力が切り替わった等で、取り込みを一度手放して取り直す
function restartVisCapture() {
  stopVisCapture();
  visFailed = false;
  visSync();
}

async function ensureVisCapture() {
  // 失敗フラグは 60 秒で解除して取り直す (起動直後の一時的な失敗を引きずらない)
  if (visFailed && Date.now() - visFailedAt > 60000) visFailed = false;
  if (visAnalyser || visFailed || visStarting) return;
  visStarting = true;
  const myGen = ++visGen;
  let stream = null;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
    for (const t of stream.getVideoTracks()) t.stop(); // 映像は不要
    if (myGen !== visGen || !visWidgets().length) {
      for (const t of stream.getTracks()) t.stop();
      return;
    }
    if (!stream.getAudioTracks().length) throw new Error('no audio track');
    visStream = stream;
    const ctx = new AudioContext();
    visCtx = ctx;
    // 出力デバイスの都合で止められることがある (切替・排他モード)。都度起こす
    ctx.onstatechange = () => { if (ctx.state === 'suspended') ctx.resume().catch(() => {}); };
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    const src = ctx.createMediaStreamSource(stream);
    visAnalyser = ctx.createAnalyser();
    // 256 だと 128 ビンで 0〜24kHz を分けることになり、1 ビン = 187Hz。
    // 音楽のエネルギーはほとんど 2kHz 以下なので、左端の数ビンに全部入ってしまう。
    // 4096 (= 2048 ビン, 1 ビン 約 12Hz) にして低音側にも解像度を持たせる
    visAnalyser.fftSize = 4096;
    visAnalyser.smoothingTimeConstant = 0.8;
    visRate = ctx.sampleRate || 48000;
    src.connect(visAnalyser);
    visData = new Uint8Array(visAnalyser.frequencyBinCount);
  } catch (e) {
    if (stream) {
      try { for (const t of stream.getTracks()) t.stop(); } catch (_) {}
      if (visStream === stream) visStream = null;
    }
    visFailed = true;
    visFailedAt = Date.now();
    console.warn('[vis] 取り込みに失敗:', (e && (e.name + ': ' + e.message)) || e);
  } finally {
    visStarting = false;
    visSync();
  }
}

const VIS_BARS_MIN = 12, VIS_BARS_MAX = 512;
const VIS_FMIN = 35, VIS_FMAX = 16000;   // 見せる音域 (下は低音、上は聞こえる高音まで)

// 各バーが受け持つ周波数ビンの範囲を作る。
// 音の高さは倍で 1 オクターブなので、等間隔ではなく対数で並べる。
// これをやらないと、音楽のエネルギーが集まる低音が左端の数本に潰れ、
// 右側はずっと動かない (= 「左ばっかり上がる」)。
function binRanges(bars, n, rate) {
  if (visBinMap && visBinMap.bars === bars && visBinMap.n === n && visBinMap.rate === rate) {
    return visBinMap.ranges;
  }
  const hzPerBin = (rate / 2) / n;
  const ratio = VIS_FMAX / VIS_FMIN;
  const ranges = [];
  for (let i = 0; i < bars; i++) {
    const lo = VIS_FMIN * Math.pow(ratio, i / bars);
    const hi = VIS_FMIN * Math.pow(ratio, (i + 1) / bars);
    let a = Math.floor(lo / hzPerBin);
    let b = Math.ceil(hi / hzPerBin);
    a = Math.min(Math.max(a, 1), n - 1);          // ビン 0 は直流成分なので使わない
    b = Math.min(Math.max(b, a + 1), n);
    ranges.push([a, b]);
  }
  visBinMap = { bars, n, rate, ranges };
  return ranges;
}

function drawVis(cv, w, live) {
  const el = cv.parentElement;
  const cw = el.clientWidth || 200;
  const ch = el.clientHeight || 80;
  if (cv.width !== cw) cv.width = cw;
  if (cv.height !== ch) cv.height = ch;
  const ctx2 = cv.getContext('2d');
  ctx2.clearRect(0, 0, cw, ch);
  const o = w.options || {};
  const bars = Math.max(VIS_BARS_MIN, Math.min(VIS_BARS_MAX, Number(o.bars) || 48));

  // 本数が増えたら隙間を詰める (詰めないと 1 本が消える太さになる)
  const slot = cw / bars;
  const gap = slot > 6 ? 2 : (slot > 3 ? 1 : 0);
  const bw = Math.max(1, slot - gap);

  ctx2.fillStyle = hexA(w.color, 0.9);
  const n = visData ? visData.length : 0;
  const ranges = (live && n) ? binRanges(bars, n, visRate) : null;
  for (let i = 0; i < bars; i++) {
    let v = 0;
    if (ranges) {
      const [a, b] = ranges[i];
      let peak = 0;
      for (let k = a; k < b; k++) if (visData[k] > peak) peak = visData[k];
      // 高音はもともとエネルギーが小さいので、右へ行くほど少し持ち上げる
      v = Math.min(1, (peak / 255) * (1 + 0.9 * (i / (bars - 1))));
    }
    const h = Math.max(2, v * ch);
    const x = i * slot;
    if (o.mirror !== false) {
      ctx2.fillRect(x, ch / 2 - h / 2, bw, h);
    } else {
      ctx2.fillRect(x, ch - h, bw, h);
    }
  }
}

// 何をもって「音が鳴っている」とするか: SMTC の再生中フラグは
// ゲームやブラウザの音では立たないことがあり、それに縛った結果
// 「一度も動かない」になっていた。ここでは解析値そのものを見る。
function visFrame() {
  if (paused) { visTimer = null; return; }   // 復帰時は onPower の visSync が再開する

  // いまの既定出力が「反応する出力」に入っていなければ、取り込み自体を手放して待機
  if (!visAllowedNow()) {
    if (visStream) stopVisCapture();
    for (const w of visWidgets()) {
      const rec = widgetEls.get(w.id);
      const cv = rec && rec.el.querySelector('.vis-canvas');
      if (cv) drawVis(cv, w, false);
    }
    visTimer = setTimeout(visFrame, 1000);
    return;
  }

  // まだ音を取り込めていない間も、待機の平らなバーは出しておく。
  // 何も描かないと「ウィジェットが消えた」ようにしか見えない。
  if (!visAnalyser) {
    for (const w of visWidgets()) {
      const rec = widgetEls.get(w.id);
      const cv = rec && rec.el.querySelector('.vis-canvas');
      if (cv) drawVis(cv, w, false);
    }
    ensureVisCapture();                      // 失敗中は 60 秒の間を置いて中で取り直す
    visTimer = setTimeout(visFrame, 1000);
    return;
  }

  visAnalyser.getByteFrequencyData(visData);
  let peak = 0;
  for (let i = 0; i < visData.length; i++) if (visData[i] > peak) peak = visData[i];
  const live = peak > 6;                       // ノイズ床より上なら「鳴っている」

  if (live) {
    if (!visFrame.logged) { visFrame.logged = true; console.log('[vis] 音を検出 (peak=' + peak + ')'); }
    visQuietSince = 0;
    for (const w of visWidgets()) {
      const rec = widgetEls.get(w.id);
      const cv = rec && rec.el.querySelector('.vis-canvas');
      if (cv) drawVis(cv, w, true);
    }
    visTimer = setTimeout(visFrame, 33);       // 鳴っている間は 30fps
    return;
  }

  // 静かになった: 一度だけ平らに戻し、あとは 250ms ごとの様子見 (描画なし)
  if (!visQuietSince) {
    visQuietSince = Date.now();
    for (const w of visWidgets()) {
      const rec = widgetEls.get(w.id);
      const cv = rec && rec.el.querySelector('.vis-canvas');
      if (cv) drawVis(cv, w, false);
    }
  }
  visTimer = setTimeout(visFrame, 250);
}

function visSync() {
  const ws = visWidgets();
  clearTimeout(visTimer);
  visTimer = null;
  if (!ws.length) {
    stopVisCapture();
    return;
  }
  if (!visAnalyser) ensureVisCapture();
  visQuietSince = 0;
  visFrame(); // 停止中でも 1 回は描いてアイドル状態を見せる
}

// ---------------------------------------------------------------- 編集モード
let drag = null;                 // { items:[{w,el,startX,startY}], primary, mode, offX, offY }
const selectedIds = new Set();
const undoStack = [];            // 位置・サイズのスナップショット (最大 50)
let wheelSnapAt = 0;
let arrowSnapAt = 0;

function findWidget(el) {
  const box = el && el.closest ? el.closest('.widget') : null;
  if (!box) return null;
  const w = widgetSrc().widgets.find(x => x.id === box.dataset.id);
  return w ? { w, el: box } : null;
}

function showBadge(text, x, y) {
  sizeBadge.style.display = 'block';
  sizeBadge.textContent = text;
  sizeBadge.style.left = Math.min(x + 18, innerWidth - 220) + 'px';
  sizeBadge.style.top = Math.min(y + 22, innerHeight - 40) + 'px';
  clearTimeout(showBadge.t);
  showBadge.t = setTimeout(() => { sizeBadge.style.display = 'none'; }, 1200);
}

function refreshSelection() {
  for (const [id, rec] of widgetEls) {
    rec.el.classList.toggle('selected', selectedIds.has(id));
  }
  const tools = $('#align-tools');
  if (tools) tools.style.display = selectedIds.size >= 2 ? 'flex' : 'none';
}

function clearSelection() {
  selectedIds.clear();
  refreshSelection();
}

// 現在の全ウィジェットの配置ジオメトリを undo 用に保存
function pushUndo() {
  undoStack.push(myWidgets().map(w => ({
    id: w.id, x: w.x, y: w.y, size: w.size, locked: !!w.locked,
    options: {
      w: (w.options || {}).w, h: (w.options || {}).h,
      wPct: (w.options || {}).wPct,
      len: (w.options || {}).len, thick: (w.options || {}).thick,
      iconSize: (w.options || {}).iconSize,
    },
  })));
  if (undoStack.length > 50) undoStack.shift();
}

function applyGeom(w, g) {
  w.x = g.x; w.y = g.y; w.size = g.size; w.locked = g.locked;
  const o = w.options || (w.options = {});
  const optsPatch = {};
  for (const k of ['w', 'h', 'wPct', 'len', 'thick', 'iconSize']) {
    if (g.options[k] !== undefined) {
      o[k] = g.options[k];
      optsPatch[k] = g.options[k];
    }
  }
  const patch = { x: w.x, y: w.y, size: w.size, locked: w.locked };
  if (Object.keys(optsPatch).length) patch.options = optsPatch;
  window.wall.editLive(w.id, patch);
  const rec = widgetEls.get(w.id);
  if (rec) {
    if (w.type === 'folder' && optsPatch.iconSize !== undefined) {
      const html = widgetHtml(w);
      rec.lastHtml = html;
      rec.el.innerHTML = html;
      fillFolderIcons(rec.el);
    }
    applyWidgetStyle(rec.el, w);
  }
}

function undo() {
  const snap = undoStack.pop();
  if (!snap) return;
  for (const g of snap) {
    const w = widgetSrc().widgets.find(x => x.id === g.id);
    if (w) applyGeom(w, g);
  }
  showBadge('取り消しました', innerWidth / 2, 80);
}

widgetsBox.addEventListener('pointerdown', (e) => {
  if (!editing || e.button !== 0) return;
  const hit = findWidget(e.target);
  if (!hit) { clearSelection(); return; }

  // Ctrl+クリック: 選択のトグルのみ
  if (e.ctrlKey) {
    if (selectedIds.has(hit.w.id)) selectedIds.delete(hit.w.id);
    else selectedIds.add(hit.w.id);
    refreshSelection();
    return;
  }
  if (!selectedIds.has(hit.w.id)) {
    selectedIds.clear();
    selectedIds.add(hit.w.id);
    refreshSelection();
  }
  if (hit.w.locked) {
    showBadge('ロック中 (右クリックで解除)', e.clientX, e.clientY);
    return;
  }

  const isHandle = e.target.classList && e.target.classList.contains('rs-handle');
  pushUndo();
  const items = [...selectedIds]
    .map(id => ({ w: widgetSrc().widgets.find(x => x.id === id), el: (widgetEls.get(id) || {}).el }))
    .filter(it => it.w && it.el && !it.w.locked)
    .map(it => ({ ...it, startX: it.w.x, startY: it.w.y }));
  const rect = hit.el.getBoundingClientRect();
  drag = {
    items, primary: hit.w,
    mode: isHandle ? 'resize' : 'move',
    offX: e.clientX - (rect.left + rect.width / 2),
    offY: e.clientY - (rect.top + rect.height / 2),
  };
  for (const it of items) it.el.classList.add('dragging');
  hit.el.setPointerCapture(e.pointerId);
});

widgetsBox.addEventListener('pointermove', (e) => {
  if (!editing || !drag) return;
  const w = drag.primary;
  const o = w.options || (w.options = {});

  if (drag.mode === 'resize') {
    const cx = (w.x / 100) * innerWidth;
    const cy = (w.y / 100) * innerHeight;
    if (w.type === 'zone') {
      o.w = Math.round(Math.max(4, Math.min(100, (Math.abs(e.clientX - cx) * 2 / innerWidth) * 100)) * 10) / 10;
      o.h = Math.round(Math.max(4, Math.min(100, (Math.abs(e.clientY - cy) * 2 / innerHeight) * 100)) * 10) / 10;
      window.wall.editLive(w.id, { options: { w: o.w, h: o.h } });
      showBadge(`${o.w.toFixed(0)}% × ${o.h.toFixed(0)}%`, e.clientX, e.clientY);
    } else if (w.type === 'line') {
      if (o.orient === 'v') {
        o.len = Math.max(3, Math.min(100, (Math.abs(e.clientY - cy) * 2 / innerHeight) * 100));
      } else {
        o.len = Math.max(3, Math.min(100, (Math.abs(e.clientX - cx) * 2 / innerWidth) * 100));
      }
      o.len = Math.round(o.len * 10) / 10;
      window.wall.editLive(w.id, { options: { len: o.len } });
      showBadge(`長さ ${o.len.toFixed(0)}%`, e.clientX, e.clientY);
    }
    const rec = widgetEls.get(w.id);
    if (rec) applyWidgetStyle(rec.el, w);
    return;
  }

  const prim = drag.items.find(it => it.w.id === w.id) || drag.items[0];
  if (!prim) return;
  let x = ((e.clientX - drag.offX) / innerWidth) * 100;
  let y = ((e.clientY - drag.offY) / innerHeight) * 100;

  const xs = [50], ys = [50];
  for (const other of myWidgets()) {
    if (!selectedIds.has(other.id)) { xs.push(other.x); ys.push(other.y); }
  }
  let sx = null, sy = null;
  for (const c of xs) if (Math.abs(x - c) < 0.7) { x = c; sx = c; break; }
  for (const c of ys) if (Math.abs(y - c) < 0.7) { y = c; sy = c; break; }
  guideV.style.display = sx != null ? 'block' : 'none';
  guideH.style.display = sy != null ? 'block' : 'none';
  if (sx != null) guideV.style.left = sx + '%';
  if (sy != null) guideH.style.top = sy + '%';

  const dx = Math.max(0, Math.min(100, x)) - prim.startX;
  const dy = Math.max(0, Math.min(100, y)) - prim.startY;
  for (const it of drag.items) {
    it.w.x = Math.max(0, Math.min(100, it.startX + dx));
    it.w.y = Math.max(0, Math.min(100, it.startY + dy));
    it.el.style.left = it.w.x + '%';
    it.el.style.top = it.w.y + '%';
    window.wall.editLive(it.w.id, { x: it.w.x, y: it.w.y });
  }
  showBadge(`${w.x.toFixed(1)}% , ${w.y.toFixed(1)}%`, e.clientX, e.clientY);
});

function endDrag() {
  if (drag) for (const it of drag.items) it.el.classList.remove('dragging');
  drag = null;
  guideV.style.display = 'none';
  guideH.style.display = 'none';
}
widgetsBox.addEventListener('pointerup', endDrag);
window.addEventListener('pointercancel', endDrag);

// 右クリックでロック切替
widgetsBox.addEventListener('contextmenu', (e) => {
  if (!editing) return;
  const hit = findWidget(e.target);
  if (!hit) return;
  e.preventDefault();
  hit.w.locked = !hit.w.locked;
  window.wall.editLive(hit.w.id, { locked: hit.w.locked });
  applyWidgetStyle(hit.el, hit.w);
  showBadge(hit.w.locked ? 'ロックしました' : 'ロック解除', e.clientX, e.clientY);
});

window.addEventListener('wheel', (e) => {
  if (!editing) return;
  const hit = findWidget(document.elementFromPoint(e.clientX, e.clientY));
  if (!hit) return;
  e.preventDefault();
  const w = hit.w;
  if (w.locked) { showBadge('ロック中', e.clientX, e.clientY); return; }
  if (Date.now() - wheelSnapAt > 800) pushUndo();
  wheelSnapAt = Date.now();
  const o = w.options || (w.options = {});
  const up = e.deltaY < 0;

  if (w.type === 'line') {
    o.thick = Math.max(1, Math.min(14, (o.thick ?? 2) + (up ? 1 : -1)));
    window.wall.editLive(w.id, { options: { thick: o.thick } });
    showBadge(`太さ ${o.thick}px`, e.clientX, e.clientY);
  } else if (w.type === 'image') {
    const step = e.shiftKey ? 4 : 1;
    o.w = Math.max(3, Math.min(100, Math.round(((o.w || 18) + (up ? step : -step)) * 10) / 10));
    window.wall.editLive(w.id, { options: { w: o.w } });
    showBadge(`幅 ${o.w}%`, e.clientX, e.clientY);
  } else if (w.type === 'visualizer') {
    const step = e.shiftKey ? 4 : 1;
    o.wPct = Math.max(10, Math.min(100, (o.wPct || 40) + (up ? step : -step)));
    window.wall.editLive(w.id, { options: { wPct: o.wPct } });
    showBadge(`幅 ${o.wPct}%`, e.clientX, e.clientY);
  } else if (['note', 'pomo', 'volume', 'nowplaying', 'todo', 'switcher', 'modeswitch'].includes(w.type)) {
    const f = up ? 1.05 : 0.95;
    const defs = { note: [240, 180], pomo: [210, 150], volume: [260, 120], nowplaying: [320, 96], todo: [250, 220], switcher: [300, 46], modeswitch: [300, 46] }[w.type];
    o.w = Math.round(Math.max(140, Math.min(800, (o.w || defs[0]) * f)));
    o.h = Math.round(Math.max(60, Math.min(600, (o.h || defs[1]) * f)));
    window.wall.editLive(w.id, { options: { w: o.w, h: o.h } });
    showBadge(`${o.w} × ${o.h}px`, e.clientX, e.clientY);
  } else if (w.type === 'folder') {
    o.iconSize = Math.max(20, Math.min(72, (o.iconSize || 34) + (up ? 2 : -2)));
    window.wall.editLive(w.id, { options: { iconSize: o.iconSize } });
    hit.el.innerHTML = widgetHtml(w);
    fillFolderIcons(hit.el);
    showBadge(`アイコン ${o.iconSize}px`, e.clientX, e.clientY);
  } else {
    const step = e.shiftKey ? 8 : 2;
    w.size = Math.max(8, Math.min(600, w.size + (up ? step : -step)));
    window.wall.editLive(w.id, { size: w.size });
    showBadge(`${Math.round(w.size)}px`, e.clientX, e.clientY);
  }
  applyWidgetStyle(hit.el, w);
}, { passive: false });

// ---- 整列 / 等間隔 ----
function selectedWidgets() {
  return [...selectedIds].map(id => widgetSrc().widgets.find(x => x.id === id)).filter(w => w && !w.locked);
}

function alignSelection(kind) {
  const ws = selectedWidgets();
  if (ws.length < 2) return;
  pushUndo();
  if (kind === 'dist-h' || kind === 'dist-v') {
    const axis = kind === 'dist-h' ? 'x' : 'y';
    const sorted = [...ws].sort((a, b) => a[axis] - b[axis]);
    const min = sorted[0][axis];
    const max = sorted[sorted.length - 1][axis];
    sorted.forEach((w, i) => { w[axis] = min + (max - min) * (i / (sorted.length - 1)); });
  } else {
    const axis = ['left', 'center', 'right'].includes(kind) ? 'x' : 'y';
    const vals = ws.map(w => w[axis]);
    let target;
    if (kind === 'left' || kind === 'top') target = Math.min(...vals);
    else if (kind === 'right' || kind === 'bottom') target = Math.max(...vals);
    else target = vals.reduce((a, b) => a + b, 0) / vals.length;
    for (const w of ws) w[axis] = target;
  }
  for (const w of ws) {
    w.x = Math.round(w.x * 100) / 100;
    w.y = Math.round(w.y * 100) / 100;
    window.wall.editLive(w.id, { x: w.x, y: w.y });
    const rec = widgetEls.get(w.id);
    if (rec) { rec.el.style.left = w.x + '%'; rec.el.style.top = w.y + '%'; }
  }
}

document.querySelectorAll('#align-tools button').forEach(b =>
  b.addEventListener('click', () => alignSelection(b.dataset.al)));

$('#edit-done').addEventListener('click', () => window.wall.finishEdit());

// デスクトップアイコンの表示切替 (編集モード中の一時的なプレビュー。設定は変えない)
const iconsBtn = $('#edit-icons');
function renderIconsBtn(visible) {
  iconsBtn.textContent = uiEn() ? (visible ? EDIT_EN['アイコンを隠す'] : EDIT_EN['アイコンを表示']) : (visible ? 'アイコンを隠す' : 'アイコンを表示');
  iconsBtn.classList.toggle('on', !visible);
}
iconsBtn.addEventListener('click', async () => {
  const now = await window.wall.getIconsVisible();
  renderIconsBtn(await window.wall.setIconsVisible(!now));
});
window.wall.onIconsState((v) => renderIconsBtn(v));

window.addEventListener('keydown', async (e) => {
  if (!editing) return;
  if (e.key === 'Escape') { window.wall.finishEdit(); return; }

  if (e.ctrlKey && (e.key === 'z' || e.key === 'Z')) { e.preventDefault(); undo(); return; }

  if (e.ctrlKey && (e.key === 'd' || e.key === 'D')) {
    e.preventDefault();
    const id = [...selectedIds][0];
    if (id) {
      const created = await window.wall.duplicateWidget(id);
      if (created && editing) {
        selectedIds.clear();
        selectedIds.add(created.id);
        refreshSelection();
        showBadge('複製しました', innerWidth / 2, 80);
      }
    }
    return;
  }

  // 矢印キー: 1px (Shift で 10px) 移動
  const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  if (ARROWS[e.key] && selectedIds.size) {
    e.preventDefault();
    if (Date.now() - arrowSnapAt > 1000) pushUndo();
    arrowSnapAt = Date.now();
    const px = e.shiftKey ? 10 : 1;
    const [mx, my] = ARROWS[e.key];
    for (const w of selectedWidgets()) {
      w.x = Math.max(0, Math.min(100, w.x + (mx * px * 100) / innerWidth));
      w.y = Math.max(0, Math.min(100, w.y + (my * px * 100) / innerHeight));
      w.x = Math.round(w.x * 1000) / 1000;
      w.y = Math.round(w.y * 1000) / 1000;
      window.wall.editLive(w.id, { x: w.x, y: w.y });
      const rec = widgetEls.get(w.id);
      if (rec) { rec.el.style.left = w.x + '%'; rec.el.style.top = w.y + '%'; }
    }
  }
});

// ---------------------------------------------------------------- フォント / 購読 / 初期化
async function injectFonts() {
  try {
    document.getElementById('gfonts').textContent = await window.wall.getFontsCss();
  } catch (_) {}
}

function applyEnv(env) {
  config = env.config;
  baseCfg = env.base || env.config;
  systemWallpaper = env.systemWallpaper || '';
  onlineWallpaper = env.onlineWallpaper || null;
  if (env.osLocale) osLocale = env.osLocale;
  if (OVERLAY) {
    const dim = Number(((config.settings || {}).overlay || {}).dim);
    document.documentElement.style.setProperty('--scrim',
      String(Math.max(0, Math.min(95, Number.isFinite(dim) ? dim : 55)) / 100));
  }
  renderAll();
}

window.wall.onConfig((env) => applyEnv(env));
window.wall.onWeather((d) => {
  if (d && d.key) weatherMap.set(d.key, d.data);
  tick(['weather', 'forecast']);
});
window.wall.onDisks((d) => { disksData = d || []; tick(['disk']); });
window.wall.onNetinfo((d) => {
  netinfoData = d;
  if (d && d.pingMs != null) {
    // スパークライン用に 0-100 スケールへ丸める (200ms を上限とみなす)
    pingHist.push(Math.min(100, d.pingMs / 2));
    if (pingHist.length > 90) pingHist.shift();
    hwHist.set('ping', pingHist);
  }
  tick(['netinfo']);
});
window.wall.onIcs((d) => {
  if (d && d.url) icsData.set(d.url, d);
  tick(['ics']);
});
window.wall.onWidgetsHidden((v) => {
  document.body.classList.toggle('whidden', !!v);
});
window.wall.onHw((d) => {
  hwData = d;
  if (d && d.ok) {
    pushHist('cpu', d.cpu && d.cpu.load);
    pushHist('gpu', d.gpu && d.gpu.load);
    pushHist('mem', d.mem && d.mem.load);
  }
  tick(['stats']);
});
window.wall.onAudioDev((d) => {
  const id = (d && d.current) || '';
  if (id === visOutId) return;
  visOutId = id;
  if (!config) return;
  // 取り込みは前の出力に張り付いているので、取り直す
  if (visWidgets().length) restartVisCapture();
});

window.wall.onMedia((d) => {
  mediaData = d;
  if (!config) return;
  tick(['nowplaying']);
  const wp = myWallpaper();
  if (wp && wp.type === 'nowplaying') renderMedia();
  visSync();
});

// バッテリー (対応機のみ。イベント駆動なのでタイマー不要)
if (navigator.getBattery) {
  navigator.getBattery().then((b) => {
    const upd = () => {
      batteryData = { level: b.level, charging: b.charging };
      tick(['battery']);
    };
    b.addEventListener('levelchange', upd);
    b.addEventListener('chargingchange', upd);
    upd();
  }).catch(() => {});
}
window.wall.onRss((d) => {
  rssData.set(d.url, d);
  tick(['rss']);
});
window.wall.onTicker((d) => {
  tickerData.set(d.symbol, d);
  tick(['ticker']);
});
window.wall.onFontsChanged(() => injectFonts());
if (OVERLAY) {
  document.body.classList.add('overlay');

  const close = () => window.wall.closeOverlay();
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); close(); }
  });
  // ウィジェットそのものではなく、余白を押したときだけ閉じる
  window.addEventListener('mousedown', (e) => {
    if (!e.target.closest('.widget')) close();
  });
}

window.wall.onEditMode((v) => {
  if (OVERLAY) return;   // ダッシュボードは配置編集の対象外
  editing = v;
  document.body.classList.toggle('edit', v);
  if (!config) return;
  if (!v) {
    endDrag();
    sizeBadge.style.display = 'none';
    clearSelection();
    undoStack.length = 0;
    // 編集中は土台基準で描いていたので、抜けたら重ねの結果に戻す。
    // 位置を何も変えていなければ config の再配信が来ず、土台基準の見た目のまま
    // 固まってしまうため、ここで明示的に描き直す
    renderWidgets();
    tick();
    visSync();
  } else {
    renderWidgets();
    tick();
    visSync();
    refreshSelection();
    applyEditI18n();
    window.wall.getIconsVisible().then(renderIconsBtn);
  }
});
window.wall.onPower(({ paused: p }) => {
  paused = p;
  document.body.classList.toggle('paused', p);
  const video = mediaBox.querySelector('video');
  if (video) { if (p) video.pause(); else video.play().catch(() => {}); }
  if (!config) return;
  if (!p) { tick(); }
  scheduleTick();
  visSync();               // 省電力から戻ったらビジュアライザーも再開
});

(async () => {
  const st = await window.wall.requestState();
  config = st.config;
  baseCfg = st.base || st.config;
  systemWallpaper = st.systemWallpaper || '';
  onlineWallpaper = st.onlineWallpaper || null;
  if (st.osLocale) osLocale = st.osLocale;
  if (OVERLAY && config) {
    const dim = Number(((config.settings || {}).overlay || {}).dim);
    document.documentElement.style.setProperty('--scrim',
      String(Math.max(0, Math.min(95, Number.isFinite(dim) ? dim : 55)) / 100));
  }
  hwData = st.hw;
  mediaData = st.media;
  if (st.audio && st.audio.current) visOutId = st.audio.current;
  if (st.weatherMap) {
    for (const [k, v] of Object.entries(st.weatherMap)) weatherMap.set(k, v);
  }
  if (st.feeds) {
    for (const [url, v] of Object.entries(st.feeds.rss || {})) rssData.set(url, { url, ...v });
    for (const [sym, v] of Object.entries(st.feeds.ticker || {})) tickerData.set(sym, { symbol: sym, ...v });
  }
  if (st.sysinfo) {
    disksData = st.sysinfo.disks || [];
    netinfoData = st.sysinfo.netinfo || null;
  }
  if (st.ics) {
    for (const [url, v] of Object.entries(st.ics)) icsData.set(url, { url, ...v });
  }
  document.body.classList.toggle('whidden', !!st.widgetsHidden);
  editing = !!st.editing;
  document.body.classList.toggle('edit', editing);
  injectFonts();
  renderAll();
})();
