// デスクトップアイコンの配置を読む / 復元する。
//
// 安全第一の設計:
//   - list() は読むだけ。1 バイトも書かない。
//   - apply() だけが書き込み。呼び出し側 (main) が復元ボタン等で明示的に呼んだときのみ。
//   - 照合は「名前」で行う。名前が一致しないアイコンには一切触れない
//     (推測して動かすくらいなら放置する)。
//   - どこかで失敗しても投げず、部分的な結果を返して静かに諦める。
//
// SysListView32 の位置は POINT を explorer のアドレス空間で受け取る必要があるため
// VirtualAllocEx + ReadProcessMemory を使う。書き込み (LVM_SETITEMPOSITION) は
// 座標を lParam に直接詰めるので遠隔メモリは不要。
//
// 「隠す」は画面外への退避で実現する。Windows にアイコンを個別に隠す API は無いが、
// 複数モニタを並べると仮想画面には必ず「どのモニタにも映らない死角」ができる。
// そこへ動かせば見えなくなる。ファイルもレジストリも触らないので後始末が要らない。
//
// アイコンの自動整列が有効だと座標はグリッドへ吸着するが、吸着先も死角の中に
// 収まるので問題にならない (指定どおりの座標に入るかではなく、着地点が
// 見えるかどうかが問題)。
'use strict';

const koffi = require('koffi');
const user32 = koffi.load('user32.dll');
const kernel32 = koffi.load('kernel32.dll');
const num = (v) => (typeof v === 'bigint' ? Number(v) : v);

const FindWindowW = user32.func('__stdcall', 'FindWindowW', 'uint64', ['str16', 'str16']);
const FindWindowExW = user32.func('__stdcall', 'FindWindowExW', 'uint64', ['uint64', 'uint64', 'str16', 'str16']);
const SendMessageW = user32.func('__stdcall', 'SendMessageW', 'int64', ['uint64', 'uint32', 'uint64', 'int64']);
const IsWindow = user32.func('__stdcall', 'IsWindow', 'bool', ['uint64']);
const GetWindowThreadProcessId = user32.func('__stdcall', 'GetWindowThreadProcessId', 'uint32', ['uint64', 'void *']);

const OpenProcess = kernel32.func('__stdcall', 'OpenProcess', 'uint64', ['uint32', 'bool', 'uint32']);
const CloseHandle = kernel32.func('__stdcall', 'CloseHandle', 'bool', ['uint64']);
const VirtualAllocEx = kernel32.func('__stdcall', 'VirtualAllocEx', 'uint64', ['uint64', 'uint64', 'uint64', 'uint32', 'uint32']);
const VirtualFreeEx = kernel32.func('__stdcall', 'VirtualFreeEx', 'bool', ['uint64', 'uint64', 'uint64', 'uint32']);
const ReadProcessMemory = kernel32.func('__stdcall', 'ReadProcessMemory', 'bool', ['uint64', 'uint64', 'void *', 'uint64', 'void *']);
const WriteProcessMemory = kernel32.func('__stdcall', 'WriteProcessMemory', 'bool', ['uint64', 'uint64', 'void *', 'uint64', 'void *']);

const GetSystemMetrics = user32.func('__stdcall', 'GetSystemMetrics', 'int', ['int']);
const GetWindowLongPtrW = user32.func('__stdcall', 'GetWindowLongPtrW', 'int64', ['uint64', 'int']);
const MonitorFromPoint = user32.func('__stdcall', 'MonitorFromPoint', 'uint64', ['int64', 'uint32']);

const SM_CXSCREEN = 0, SM_CYSCREEN = 1;   // 主モニタの大きさ (主モニタの原点は常に 0,0)
const SM_XVIRTUALSCREEN = 76, SM_YVIRTUALSCREEN = 77;
const SM_CXVIRTUALSCREEN = 78, SM_CYVIRTUALSCREEN = 79;
const MONITOR_DEFAULTTONULL = 0;
const GWL_STYLE = -16;
const LVS_AUTOARRANGE = 0x0100;

const LVM_FIRST = 0x1000;
const LVM_GETITEMCOUNT = LVM_FIRST + 4;
const LVM_GETITEMPOSITION = LVM_FIRST + 16;
const LVM_SETITEMPOSITION = LVM_FIRST + 15;
const LVM_GETITEMSPACING = LVM_FIRST + 51;
const LVM_GETITEMTEXTW = LVM_FIRST + 115;
const PROCESS_VM = 0x0008 | 0x0010 | 0x0020;  // OPERATION | READ | WRITE
const MEM = 0x1000 | 0x2000, RELEASE = 0x8000, PAGE_RW = 0x04;
const pack = (x, y) => ((y & 0xFFFF) << 16) | (x & 0xFFFF);

// SHELLDLL_DefView 直下の SysListView32 を探す (attach と同じ理屈)
function findListView() {
  const progman = num(FindWindowW('Progman', null));
  let def = progman ? num(FindWindowExW(progman, 0, 'SHELLDLL_DefView', null)) : 0;
  if (!def) {
    let w = 0;
    for (let guard = 0; guard < 512 && (w = num(FindWindowExW(0, w, 'WorkerW', null))); guard++) {
      const d = num(FindWindowExW(w, 0, 'SHELLDLL_DefView', null));
      if (d) { def = d; break; }
    }
  }
  return def ? num(FindWindowExW(def, 0, 'SysListView32', null)) : 0;
}

// explorer を開いて遠隔バッファを確保。使い終わったら session.close() を必ず呼ぶ
function openSession() {
  const lv = findListView();
  if (!lv || !IsWindow(lv)) return null;
  const count = num(SendMessageW(lv, LVM_GETITEMCOUNT, 0, 0));
  if (count <= 0 || count > 100000) return null;

  const pidBuf = Buffer.alloc(4);
  GetWindowThreadProcessId(lv, pidBuf);
  const pid = pidBuf.readUInt32LE(0);
  if (!pid) return null;

  const h = num(OpenProcess(PROCESS_VM, false, pid));
  if (!h) return null;

  // POINT(8) + テキスト(520) + LVITEMW(88)
  const remote = num(VirtualAllocEx(h, 0, 1024, MEM, PAGE_RW));
  if (!remote) { CloseHandle(h); return null; }

  return {
    lv, h, count,
    pPoint: remote,
    pText: remote + 16,
    pItem: remote + 16 + 520,
    close() {
      try { VirtualFreeEx(h, remote, 0, RELEASE); } catch (_) {}
      try { CloseHandle(h); } catch (_) {}
    },
  };
}

function readPos(s, i) {
  if (!num(SendMessageW(s.lv, LVM_GETITEMPOSITION, i, s.pPoint))) return null;
  const buf = Buffer.alloc(8), rd = Buffer.alloc(8);
  if (!ReadProcessMemory(s.h, s.pPoint, buf, 8, rd)) return null;
  return { x: buf.readInt32LE(0), y: buf.readInt32LE(4) };
}

function readName(s, i) {
  const item = Buffer.alloc(88);
  item.writeInt32LE(0, 8);                          // iSubItem = 0
  item.writeBigUInt64LE(BigInt(s.pText), 24);       // pszText -> remote text buf
  item.writeInt32LE(260, 32);                       // cchTextMax
  const wr = Buffer.alloc(8);
  if (!WriteProcessMemory(s.h, s.pItem, item, 88, wr)) return '';
  const len = num(SendMessageW(s.lv, LVM_GETITEMTEXTW, i, s.pItem));
  const tb = Buffer.alloc(520), rd = Buffer.alloc(8);
  if (!ReadProcessMemory(s.h, s.pText, tb, 520, rd)) return '';
  return tb.toString('utf16le', 0, Math.max(0, Math.min(520, len * 2)));
}

// 画面座標 (x, y) がどのモニタにも属さないか
function isOffScreen(sx, sy) {
  const pt = (BigInt(sy & 0xFFFFFFFF) << 32n) | BigInt(sx >>> 0);
  return !num(MonitorFromPoint(pt, MONITOR_DEFAULTTONULL));
}

// いまの仮想画面の原点 (スクリーン座標)。
// listview のアイコン座標はこの点を (0,0) とした相対座標なので、
// モニタ構成が変わると同じ数値でも指す場所が変わる。
// 保存時の原点を控えておき、使うときに差分だけずらす。
function origin() {
  return { x: GetSystemMetrics(SM_XVIRTUALSCREEN), y: GetSystemMetrics(SM_YVIRTUALSCREEN) };
}

// デスクトップの「アイコンの自動整列」がオンか。オンだと explorer が
// 並べ直してしまうので、隠すのも位置の復元も効かない。null = 分からない
function autoArrange() {
  const lv = findListView();
  if (!lv || !IsWindow(lv)) return null;
  try { return !!(num(GetWindowLongPtrW(lv, GWL_STYLE)) & LVS_AUTOARRANGE); }
  catch (_) { return null; }
}

// 保存時の原点と今の原点の差。原点情報が無い古いデータは「今と同じ」とみなす
function originDelta(savedOrigin, cur) {
  return {
    dx: (savedOrigin && Number.isFinite(savedOrigin.x) ? savedOrigin.x : cur.x) - cur.x,
    dy: (savedOrigin && Number.isFinite(savedOrigin.y) ? savedOrigin.y : cur.y) - cur.y,
  };
}

// 控えてある元位置 (記録ごとの原点つき) を今の原点基準へ引き直す。
// 今の画面に無ければ null
function homeToCurrent(h, cur, isOff) {
  if (!h) return null;
  const x = (h.x | 0) + ((Number.isFinite(h.ox) ? h.ox : cur.x) - cur.x);
  const y = (h.y | 0) + ((Number.isFinite(h.oy) ? h.oy : cur.y) - cur.y);
  return isOff(cur.x + x, cur.y + y) ? null : { x, y };
}

const STEP_X = 130, STEP_Y = 126;   // フォールバック用の規定アイコン間隔
const cellKey = (x, y) => Math.round(x / STEP_X) + ',' + Math.round(y / STEP_Y);

function readItemSpacing(lv) {
  if (!lv) return null;
  const sp = num(SendMessageW(lv, LVM_GETITEMSPACING, 0, 0));
  const dx = sp & 0xFFFF;
  const dy = (sp >>> 16) & 0xFFFF;
  return (dx >= 60 && dx <= 240 && dy >= 60 && dy <= 240) ? { dx, dy } : null;
}

// 座標群の多数派から Explorer の実アイコン間隔と格子位相 (startX/startY) を割り出す
function detectAxis(vals, fallback) {
  if (!vals.length) return { step: fallback, start: 0 };
  const uniq = [...new Set(vals.map(v => v | 0))].sort((a, b) => a - b);
  const candSet = new Set([fallback]);
  const adjCount = new Map();
  for (let i = 0; i < uniq.length; i++) {
    if (i + 1 < uniq.length) {
      const ad = uniq[i + 1] - uniq[i];
      if (ad >= 60 && ad <= 240) adjCount.set(ad, (adjCount.get(ad) || 0) + 1);
    }
    for (let j = i + 1; j < uniq.length; j++) {
      const d = uniq[j] - uniq[i];
      if (d > 240) break;
      if (d >= 60) candSet.add(d);
    }
  }
  let best = { step: fallback, start: 0, aligned: -1, adj: -1 };
  for (const d of candSet) {
    const freq = new Map();
    let bestMod = 0, bestCount = 0;
    for (const v of vals) {
      const r = (((v | 0) % d) + d) % d;
      const c = (freq.get(r) || 0) + 1;
      freq.set(r, c);
      if (c > bestCount) { bestCount = c; bestMod = r; }
    }
    const adj = adjCount.get(d) || 0;
    const better = bestCount > best.aligned
      || (bestCount === best.aligned && d === fallback && best.step !== fallback)
      || (bestCount === best.aligned && adj > best.adj)
      || (bestCount === best.aligned && adj === best.adj && best.step !== fallback && d < best.step);
    if (better) best = { step: d, start: bestMod, aligned: bestCount, adj };
  }
  return { step: best.step, start: best.start };
}

function detectGrid(rows, fallbackDx = STEP_X, fallbackDy = STEP_Y) {
  if (!Array.isArray(rows) || !rows.length) {
    return { dx: fallbackDx, dy: fallbackDy, startX: 0, startY: 0 };
  }
  const ax = detectAxis(rows.map(r => r.x), fallbackDx);
  const ay = detectAxis(rows.map(r => r.y), fallbackDy);
  return { dx: ax.step, dy: ay.step, startX: ax.start, startY: ay.start };
}

// アイコン1セル分の四隅すべてが画面外なら完全に隠れている
function isCellOffScreen(lx, ly, ox, oy, dx = STEP_X, dy = STEP_Y, offFn = isOffScreen) {
  const w = Math.max(1, dx | 0), h = Math.max(1, dy | 0);
  return offFn(ox + lx, oy + ly)
    && offFn(ox + lx + w - 1, oy + ly)
    && offFn(ox + lx, oy + ly + h - 1)
    && offFn(ox + lx + w - 1, oy + ly + h - 1);
}

function visibleRowsGrid(rows, ox, oy, lv = null) {
  const targetLv = lv || findListView();
  const sp = readItemSpacing(targetLv);
  const vis = (rows || []).filter(c => !isOffScreen(ox + c.x, oy + c.y));
  return detectGrid(vis.length >= 2 ? vis : rows, sp ? sp.dx : STEP_X, sp ? sp.dy : STEP_Y);
}

// 画面に映る空きセルを集める。taken は cellKey の Set。
// 仮想画面の左上から詰めると、モニタを左や上に並べている環境では
// 「サブモニタから埋まる」ことになる (実害: 行き場のないアイコンが
// 縦置きのサブへ飛び、それを保存すると座標ごと焼き付いた)。
// なので主モニタの中を先に、その後で残りを走査する。
function freeVisibleCells(limit, taken) {
  const o = origin();
  const vw = GetSystemMetrics(SM_CXVIRTUALSCREEN);
  const vh = GetSystemMetrics(SM_CYVIRTUALSCREEN);
  // 主モニタはスクリーン座標で常に (0,0) 始まり
  const pw = GetSystemMetrics(SM_CXSCREEN);
  const ph = GetSystemMetrics(SM_CYSCREEN);
  const inPrimary = (lx, ly) => {
    const sx = o.x + lx, sy = o.y + ly;
    return sx >= 0 && sx < pw && sy >= 0 && sy < ph;
  };
  const out = [];
  const scan = (accept) => {
    for (let ly = 0; ly < vh && out.length < limit; ly += STEP_Y) {
      for (let lx = 0; lx < vw && out.length < limit; lx += STEP_X) {
        if (!accept(lx, ly)) continue;
        if (isOffScreen(o.x + lx, o.y + ly)) continue;
        const k = cellKey(lx, ly);
        if (taken && taken.has(k)) continue;
        if (taken) taken.add(k);
        out.push({ x: lx, y: ly });
      }
    }
  };
  scan(inPrimary);                                   // まず主モニタ
  scan((lx, ly) => !inPrimary(lx, ly));              // それから残り
  return out;
}

// 復元の計画を立てる純粋関数。画面に依存する判定は env で注入する (テスト用)。
//   want        : [{name,x,y}] 保存時の座標 (savedOrigin 基準)
//   hide        : [名前...]
//   savedOrigin : 保存時の仮想画面原点。無ければ「今と同じ」とみなす
//   home        : {名前 -> {x,y,ox,oy}} 最後に見えていた位置 (各自の原点つき)
//   stay        : [{name,x,y}] 動かさない現存アイコン (セルの重なり回避用)
//   env         : { origin:{x,y}, isOff(sx,sy), slots(n), freeCells(n, taken) }
//   stayOff     : [{name,x,y}] 既に退避スロットにいる動かないアイコン (スロット衝突回避用)
// 戻り値 { moves:[{name,x,y}], parked:[{name,x,y}], rescued, celled }
function planMoves(want, hide, savedOrigin, home, stay, env, stayOff = [], grid = null) {
  const cur = env.origin;
  const { dx, dy } = originDelta(savedOrigin, cur);
  const homeAt = (name) => homeToCurrent(home && home[name], cur, env.isOff);

  const hideSet = new Set(hide);
  const taken = new Set();
  for (const it of (stay || [])) taken.add(cellKey(it.x, it.y));

  const moves = [];
  const lost = [];
  let rescued = 0;
  for (const it of want) {
    if (hideSet.has(it.name)) continue;        // 隠す指定が優先
    const t = { x: (it.x | 0) + dx, y: (it.y | 0) + dy };
    if (!env.isOff(cur.x + t.x, cur.y + t.y)) {
      moves.push({ name: it.name, x: t.x, y: t.y });
      taken.add(cellKey(t.x, t.y));
      continue;
    }
    // 保存座標が今の画面に無い -> 控えてある元位置 -> それも無ければ空きセル
    const h = homeAt(it.name);
    if (h) { moves.push({ name: it.name, x: h.x, y: h.y }); taken.add(cellKey(h.x, h.y)); rescued++; }
    else lost.push(it.name);
  }
  const cells = env.freeCells(lost.length, taken);
  let celled = 0;
  lost.forEach((name, i) => {
    const c = cells[i];
    if (c) { moves.push({ name, x: c.x, y: c.y }); celled++; }
  });

  const parked = [];
  const gx = (grid && grid.dx) || STEP_X;
  const gy = (grid && grid.dy) || STEP_Y;
  const offList = stayOff || [];
  // cellKey の固定丸めではスナップ後座標とズレて衝突を見落とすため、実距離で判定する
  const collidesOff = (slot) => offList.some(c => Math.abs(c.x - slot.x) < gx * 0.75 && Math.abs(c.y - slot.y) < gy * 0.75);
  const rawSlots = env.slots(hideSet.size + offList.length) || [];
  const freeSlots = rawSlots.filter(slot => !collidesOff(slot));
  let si = 0;
  for (const name of hideSet) {
    const slot = freeSlots[si];
    if (!slot) break;                          // 死角が尽きた
    parked.push({ name, x: slot.x, y: slot.y });
    si++;
  }
  return { moves, parked, rescued, celled };
}

// 保存済みの並びを、保存時の原点から今の原点へ引き直す。
// 死角にいた分は home に控えた元位置へ直す。戻り値の座標は今の原点基準
function unparkRows(rows, savedOrigin, home) {
  const cur = origin();
  const { dx, dy } = originDelta(savedOrigin, cur);
  let repaired = 0;
  const out = (rows || []).map(it => {
    const x = (it.x | 0) + dx, y = (it.y | 0) + dy;
    if (!isOffScreen(cur.x + x, cur.y + y)) return { ...it, x, y };
    const h = homeToCurrent(home && home[it.name], cur, isOffScreen);
    if (h) { repaired++; return { ...it, x: h.x, y: h.y }; }
    return { ...it, x, y };                    // 直せないものはそのまま (原点だけ引き直す)
  });
  out.repaired = repaired;
  return out;
}

// 退避先 (listview 座標) の一覧を作る。
// listview の原点は仮想画面の原点と一致するので、そのままオフセットできる。
// 見つからなければ空配列 = この環境では隠せない。
function parkingSlots(limit = 64, grid = null, offFn = isOffScreen, box = null) {
  const ox = box ? box.ox : GetSystemMetrics(SM_XVIRTUALSCREEN);
  const oy = box ? box.oy : GetSystemMetrics(SM_YVIRTUALSCREEN);
  const vw = box ? box.vw : GetSystemMetrics(SM_CXVIRTUALSCREEN);
  const vh = box ? box.vh : GetSystemMetrics(SM_CYVIRTUALSCREEN);
  const stepX = (grid && grid.dx) || STEP_X;
  const stepY = (grid && grid.dy) || STEP_Y;
  const sx0 = (grid && Number.isFinite(grid.startX)) ? (((grid.startX % stepX) + stepX) % stepX) : 0;
  const sy0 = (grid && Number.isFinite(grid.startY)) ? (((grid.startY % stepY) + stepY) % stepY) : 0;

  const scan = (startX, startY) => {
    const out = [];
    for (let ly = startY; ly + stepY <= vh && out.length < limit; ly += stepY) {
      for (let lx = startX; lx + stepX <= vw && out.length < limit; lx += stepX) {
        if (isCellOffScreen(lx, ly, ox, oy, stepX, stepY, offFn)) out.push({ x: lx, y: ly });
      }
    }
    return out;
  };
  const aligned = scan(sx0, sy0);
  return (aligned.length || (sx0 === 0 && sy0 === 0)) ? aligned : scan(0, 0);
}

// この環境で隠せるか (死角がいくつあるか)
function hideCapacity() {
  const all = list();
  if (!all) return parkingSlots(200).length;
  const ox = GetSystemMetrics(SM_XVIRTUALSCREEN);
  const oy = GetSystemMetrics(SM_YVIRTUALSCREEN);
  return parkingSlots(200, visibleRowsGrid(all, ox, oy)).length;
}

// 全アイコンの {name, x, y} を返す (読むだけ)。取れなければ null
function list() {
  const s = openSession();
  if (!s) return null;
  const out = [];
  try {
    for (let i = 0; i < s.count; i++) {
      const pos = readPos(s, i);
      const name = readName(s, i);
      if (name && pos) out.push({ name, x: pos.x, y: pos.y });
    }
  } catch (_) {
    return null;
  } finally {
    s.close();
  }
  return out;
}

// 保存済みの配置 (list()の戻り値と同じ形) を名前で照合して書き戻す。
//   saved : [{name, x, y}] 表示したいアイコンとその位置 (保存時の原点基準)
//   hidden: [名前...]       画面外へ退避したいアイコン
//   opts  : { origin:{x,y} 保存時の仮想画面原点, home:{名前->{x,y,ox,oy}} }
// 保存時とモニタ構成が違っても、原点の差分を引き直して同じ場所へ戻す。
// それでも今の画面に無い座標は、元位置 -> 空きセルの順で必ず見える場所にする。
// 戻り値 {moved, hidden, skipped, rescued, celled, total}
function apply(saved, hidden = [], opts = {}) {
  const want = Array.isArray(saved) ? saved : [];
  const hide = Array.isArray(hidden) ? hidden.filter(Boolean) : [];
  if (!want.length && !hide.length) return { moved: 0, hidden: 0, skipped: 0, rescued: 0, celled: 0, total: 0 };

  const s = openSession();
  if (!s) return null;

  try {
    // 現在の全アイコン (名前 -> index と、動かさないものの位置)
    const nameToIndex = new Map();
    const current = [];
    for (let i = 0; i < s.count; i++) {
      const name = readName(s, i);
      if (!name || nameToIndex.has(name)) continue;
      nameToIndex.set(name, i);
      const pos = readPos(s, i);
      if (pos) current.push({ name, x: pos.x, y: pos.y });
    }

    // 計画: スナップに無い現存アイコンは動かさないので、そのセルは避ける
    const known = new Set([...want.map(w => w.name), ...hide]);
    const o = origin();
    const grid = visibleRowsGrid(current, o.x, o.y, s.lv);
    const stay = current.filter(c => !known.has(c.name) && !isCellOffScreen(c.x, c.y, o.x, o.y, grid.dx, grid.dy));
    const stayOff = current.filter(c => !known.has(c.name) && isCellOffScreen(c.x, c.y, o.x, o.y, grid.dx, grid.dy));
    const env = {
      origin: o,
      isOff: isOffScreen,
      slots: (n) => parkingSlots(n, grid),
      freeCells: (n, taken) => freeVisibleCells(n, taken),
    };
    const plan = planMoves(want, hide, opts.origin, opts.home, stay, env, stayOff, grid);

    // 隠すアイコンを先に退避して画面内のセルを空けてから、残りを目標位置へ配置する
    let moved = 0, skipped = 0, hid = 0;
    for (const m of plan.parked) {
      const i = nameToIndex.get(m.name);
      if (i == null) { skipped++; continue; }
      num(SendMessageW(s.lv, LVM_SETITEMPOSITION, i, pack(m.x, m.y)));
      hid++;
    }
    const placedMoves = [];
    for (const m of plan.moves) {
      const i = nameToIndex.get(m.name);
      if (i == null) { skipped++; continue; }
      const tx = m.x | 0, ty = m.y | 0;
      num(SendMessageW(s.lv, LVM_SETITEMPOSITION, i, pack(tx, ty)));
      placedMoves.push({ i, x: tx, y: ty });
      moved++;
    }
    // 2個以上の移動時は、入れ替え先の既存アイコンと一時衝突して弾かれた分を2パス目で補正する
    if (placedMoves.length >= 2) {
      for (const m of placedMoves) {
        const p = readPos(s, m.i);
        if (!p || Math.abs(p.x - m.x) > 8 || Math.abs(p.y - m.y) > 8) {
          num(SendMessageW(s.lv, LVM_SETITEMPOSITION, m.i, pack(m.x, m.y)));
        }
      }
    }

    return {
      moved, hidden: hid, skipped,
      rescued: plan.rescued, celled: plan.celled,
      total: want.length + hide.length,
    };
  } catch (_) {
    return null;
  } finally {
    s.close();
  }
}

function partitionVisible(rows) {
  const ox = GetSystemMetrics(SM_XVIRTUALSCREEN);
  const oy = GetSystemMetrics(SM_YVIRTUALSCREEN);
  const grid = visibleRowsGrid(rows, ox, oy);
  const isHidden = (i) => isCellOffScreen(i.x, i.y, ox, oy, grid.dx, grid.dy);
  return { visible: rows.filter(i => !isHidden(i)), hidden: rows.filter(isHidden) };
}

// いま画面に見えているアイコン (一部でもモニタにはみ出したものを含む) を {name,x,y} で返す。
// 「最後に見えていた位置」の記録と逃げ戻り検知の両方に使う。
function visibleList() {
  const all = list();
  return all ? partitionVisible(all).visible : null;
}

// いま画面外 (セル四隅すべてがどのモニタにも映らない位置) にいるアイコン
function strandedNames() {
  const all = list();
  return all ? partitionVisible(all).hidden.map(i => i.name) : null;
}

// 画面外のアイコンを全部、見える場所へ並べ直す。
// 元位置が分からなくても必ず戻せる最後の手段なので、
// 保存データに頼らず「空いている見えるセル」を自前で探して置く。
// home: {名前 -> {x,y}} 最後に見えていた位置。あればそこへ戻す。
// 無い / 埋まっている場合だけ、空いている見えるセルへ置く。
function showAll(home = {}) {
  const all = list();
  if (!all) return null;
  const o = origin();

  const stranded = all.filter(i => isOffScreen(o.x + i.x, o.y + i.y));
  if (!stranded.length) return { moved: 0, stranded: 0 };

  // 見えている位置は埋まっているとみなす
  const taken = new Set(all
    .filter(i => !isOffScreen(o.x + i.x, o.y + i.y))
    .map(i => cellKey(i.x, i.y)));

  const s2 = openSession();
  if (!s2) return null;
  try {
    const nameToIndex = new Map();
    for (let i = 0; i < s2.count; i++) {
      const n = readName(s2, i);
      if (n && !nameToIndex.has(n)) nameToIndex.set(n, i);
    }
    const put = (idx, x, y) => {
      num(SendMessageW(s2.lv, LVM_SETITEMPOSITION, idx, pack(x, y)));
      taken.add(cellKey(x, y));
    };

    let moved = 0, restored = 0, placed = 0;
    const needCell = [];
    for (const it of stranded) {
      const i = nameToIndex.get(it.name);
      if (i == null) continue;
      const h = homeToCurrent(home[it.name], o, isOffScreen);
      if (h && !taken.has(cellKey(h.x, h.y))) {
        put(i, h.x, h.y);
        moved++; restored++;
        continue;
      }
      // home が埋まっている / 無い -> あとで空きセルへ。近い場所を選べるよう home も覚えておく
      needCell.push({ i, near: h });
    }
    if (needCell.length) {
      // 空きセルを多めに集めておき、home が分かるものは一番近いセルを選ぶ。
      // 分からないものは残りを上から順に使う (以前の並べ直しと同じ)
      const cells = freeVisibleCells(needCell.length * 4 + 8, new Set(taken));
      const used = new Set();
      const pick = (near) => {
        let best = -1, bestD = Infinity;
        for (let k = 0; k < cells.length; k++) {
          if (used.has(k)) continue;
          if (!near) { best = k; break; }
          const d = (cells[k].x - near.x) ** 2 + (cells[k].y - near.y) ** 2;
          if (d < bestD) { bestD = d; best = k; }
        }
        if (best < 0) return null;
        used.add(best);
        return cells[best];
      };
      for (const it of needCell) {
        const c = pick(it.near);
        if (!c) continue;
        put(it.i, c.x, c.y);
        moved++;
        if (it.near) restored++; else placed++;
      }
    }
    return { moved, restored, placed, stranded: stranded.length };
  } catch (_) {
    return null;
  } finally {
    s2.close();
  }
}

function available() {
  const lv = findListView();
  return !!(lv && IsWindow(lv));
}

module.exports = {
  list, apply, available, hideCapacity, parkingSlots, strandedNames, showAll, visibleList,
  origin, originDelta, homeToCurrent, autoArrange, planMoves, unparkRows, freeVisibleCells,
  detectGrid, isCellOffScreen };
