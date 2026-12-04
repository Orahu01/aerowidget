// 本物の main プロセスの検査。
//
//   実行: node scripts/apptest.js
//
// 3 部構成:
//   A. 静的検査 — レンダラが invoke するチャンネルすべてに main 側の handle があるか。
//      「画面は呼ぶが誰も受けない」系の壊れ方をコードを動かさず捕まえる。
//      また、実デスクトップのアイコンを動かすため実行時には検証できない一部の
//      分岐 (後述) を、ソースの文字列一致で最低限の退行検知だけしておく。
//   B. 実起動検査 (既定の構成) — 砂場の userData に決まった config を置き、WW_SELFTEST=1 で
//      本物のアプリを起動。main.js 内のセルフテストがマイグレーション・土台の不変・
//      排他・合成・重ねと対話ウィジェット窓の同期・モード名の参照整合を実プロセスで検証する。
//   C. 実起動検査 (シーン無効の構成) — シーンのマスタースイッチが切ってあるとき、
//      ルールが 1 つも条件へ移行されないことだけを別 config で確かめる。
//
//   デスクトップの実アイコンには一切触れない (icons.apply() を呼ぶ経路は使わない)。
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
let fail = 0;

// ---------------- A0. 純ロジック補助モジュールの単体検査 ----------------
{
  const ics = require('../src/main/ics');
  const feeds = require('../src/main/feeds');
  const lhm = require('../src/main/lhm');
  const assertEq = (label, got, want) => {
    const g = JSON.stringify(got), w = JSON.stringify(want);
    if (g !== w) { fail++; console.log(`✗ ${label}\n    got : ${g}\n    want: ${w}`); }
  };

  const pad2 = (n) => String(n).padStart(2, '0');
  const ymd = (d) => `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}`;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const yesterday = new Date(today.getTime() - 86400000);
  const tomorrow = new Date(today.getTime() + 86400000);
  const dayAfter = new Date(today.getTime() + 2 * 86400000);
  const icsSample = [
    'BEGIN:VCALENDAR',
    'BEGIN:VEVENT',
    `DTSTART:${ymd(tomorrow)}T100000`,
    `DTEND:${ymd(tomorrow)}T110000`,
    'SUMMARY:大切な会議',
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    'SUMMARY:Reminder',
    'END:VALARM',
    'END:VEVENT',
    'BEGIN:VEVENT',
    `DTSTART;VALUE=DATE:${ymd(yesterday)}`,
    `DTEND;VALUE=DATE:${ymd(today)}`,
    'SUMMARY:昨日の終日予定',
    'END:VEVENT',
    'BEGIN:VEVENT',
    `DTSTART;VALUE=DATE:${ymd(today)}`,
    'RRULE:FREQ=DAILY;COUNT=3',
    `EXDATE;VALUE=DATE:${ymd(today)},${ymd(dayAfter)}`,
    'SUMMARY:繰り返し予定',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
  const parsedEvents = ics.parseIcs(icsSample, 7);
  assertEq('ics: VALARM の SUMMARY 無視 & 昨日の終日除外 & 複数 EXDATE 除外',
    parsedEvents.map(e => e.title),
    ['繰り返し予定', '大切な会議']);

  assertEq('feeds: decodeEntities の安全性と16進対応',
    feeds.decodeEntities('<b>見出し</b> &#99999999; &#x3042; &lt;tag&gt;'),
    '見出し  あ <tag>');

  assertEq('lhm: 3桁カンマ数値', lhm.parseNum('1,234.5 MB/s'), 1234.5);
  assertEq('lhm: 小数カンマ数値', lhm.parseNum('45,3 °C'), 45.3);
  if (fail === 0) console.log('補助モジュール単体検査: 全 PASS');
}

// ---------------- A1. IPC の対応漏れ ----------------
{
  const invoked = new Set();
  for (const f of fs.readdirSync(path.join(ROOT, 'src/preload'))) {
    const src = fs.readFileSync(path.join(ROOT, 'src/preload', f), 'utf8');
    for (const m of src.matchAll(/ipcRenderer\.invoke\('([^']+)'/g)) invoked.add(m[1]);
  }
  const handled = new Set();
  for (const f of fs.readdirSync(path.join(ROOT, 'src/main'))) {
    if (!f.endsWith('.js')) continue;
    const src = fs.readFileSync(path.join(ROOT, 'src/main', f), 'utf8');
    for (const m of src.matchAll(/ipcMain\.handle\('([^']+)'/g)) handled.add(m[1]);
  }
  const missing = [...invoked].filter(c => !handled.has(c));
  if (missing.length) {
    fail++;
    console.log('✗ 受け手のない IPC:', missing.join(', '));
  } else {
    console.log(`IPC 対応: invoke ${invoked.size} 件すべてに handle あり`);
  }
}

// ---------------- A2. 実行時に検証できない分岐の静的ガード ----------------
// onDisplayChanged() の自動復元と switcher:applyIcons は、どちらも
// applyIconSnapshot() を経由し、これが icons.apply() で実デスクトップのアイコンを
// 動かす。ここを本当に起動して確かめることはできない (アイコンには絶対に触れない) ので、
// せめて「意図した形で呼んでいるか」だけソースの文字列一致で見張る。
// どちらも過去に一度壊れた実装 (5.9.28 時点のバグハントで確定) の再発防止線
{
  const src = fs.readFileSync(path.join(ROOT, 'src/main/main.js'), 'utf8');
  const guards = [
    ['自動復元は activate:false で呼ぶ (人操作でないので条件を壊さない)', /applyIconSnapshot\(cur\.iconAutoRestore,\s*false\)/],
    ['切り替えボタンは押されたモードを当てるだけ (解除の分岐を持たない)', /switcher:applyIcons[\s\S]{0,400}?return !!applyIconSnapshot\(name\)\.ok;\s*\}\);/],
    // 自動起動: タスクは管理者権限を要求しない (/rl limited)。/rl highest だと
    // 通常ユーザーでは登録に失敗したり、壁紙の WorkerW 貼り付けと権限が食い違ったりする
    ['自動起動タスクは非管理者権限で作る', /'\/rl',\s*'limited'/],
    // 新しいタスクを作る前に、旧方式 (レジストリ) と旧タスクの両方を必ず消す。
    // 消さずに作ると、次回ログオンで二重起動する
    ['自動起動: 新規作成の前に旧方式を両方とも消す', /setLoginItemSettings\(\{ openAtLogin: false[\s\S]{0,200}schtasks\(\['\/delete'/],
  ];
  for (const [label, re] of guards) {
    if (re.test(src)) console.log(`静的ガード OK: ${label}`);
    else { fail++; console.log(`✗ 静的ガード失敗: ${label}`); }
  }

  // config:import / backup:restore は必ず「配る前に統合」の順でなければならない。
  // config.replace() は読み込んだ瞬間に 'change' を配ってしまうので、
  // unifyModes(parsed) が config.replace(parsed の後ろにあると、
  // 統合前の (scenes.enabled な) 旧シーンエンジンが一瞬だけ動いて土台を書き換える。
  // これはダイアログを開く経路なので実起動では検証できず、順序を文字列の出現位置で見張る
  const orderGuards = [
    ['取り込みは配る前に統合する', /ipcMain\.handle\('config:import'/],
    ['復元は配る前に統合する', /ipcMain\.handle\('backup:restore'/],
  ];
  for (const [label, marker] of orderGuards) {
    const start = src.search(marker);
    if (start < 0) { fail++; console.log(`✗ 静的ガード失敗 (見つからない): ${label}`); continue; }
    const body = src.slice(start, start + 1200);
    const iUnify = body.indexOf('unifyModes(parsed)');
    const iReplace = body.indexOf('config.replace(parsed');
    if (iUnify >= 0 && iReplace >= 0 && iUnify < iReplace) console.log(`静的ガード OK: ${label}`);
    else { fail++; console.log(`✗ 静的ガード失敗: ${label} (unify=${iUnify}, replace=${iReplace})`); }
  }
}

// ---------------- 実起動検査の共通処理 ----------------
function runSelftest(label, fixture, env) {
  const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'aw-apptest-'));
  fs.writeFileSync(path.join(ud, 'config.json'), JSON.stringify(fixture, null, 2));
  const electron = path.join(ROOT, 'node_modules', '.bin', process.platform === 'win32' ? 'electron.cmd' : 'electron');
  const r = spawnSync(electron, ['.', `--user-data-dir=${ud}`], {
    cwd: ROOT, shell: process.platform === 'win32',
    env: { ...process.env, WW_SELFTEST: '1', WW_NO_FS: '1', ...env },
    encoding: 'utf8', timeout: 90000,
  });
  const out = (r.stdout || '') + (r.stderr || '');
  console.log(`--- ${label} ---`);
  for (const line of out.split(/\r?\n/)) {
    if (/SELFTEST/.test(line)) console.log(line);
  }
  if (r.status !== 0) {
    fail++;
    console.log(`✗ ${label} が失敗 (exit=${r.status})`);
    if (!/SELFTEST/.test(out)) console.log(out.slice(-1500));
  }
  try { fs.rmSync(ud, { recursive: true, force: true }); } catch (_) {}
}

const wallA = { default: { type: 'custom', value: { kind: 'solid', colors: ['#301020'] }, dim: 0, blur: 0 }, byDisplay: {} };
const wallB = { default: { type: 'custom', value: { kind: 'solid', colors: ['#103020'] }, dim: 0, blur: 0 }, byDisplay: {} };

// ---------------- B. 実起動検査 (既定の構成) ----------------
runSelftest('B: 既定の構成', {
  version: 2,
  wallpapers: { default: { type: 'custom', value: { kind: 'solid', colors: ['#141821'] }, dim: 0, blur: 0 }, byDisplay: {} },
  widgets: [
    { id: 'w1', type: 'clock', display: 0, x: 50, y: 30, size: 96, color: '#fff', opacity: 1, shadow: 'none', letterSpacing: 0, font: 'Segoe UI', options: {} },
    { id: 'w2', type: 'date', display: 0, x: 50, y: 60, size: 24, color: '#fff', opacity: 1, shadow: 'none', letterSpacing: 0, font: 'Segoe UI', options: {} },
    { id: 'w3', type: 'folder', display: 0, x: 20, y: 70, size: 12, color: '#fff', opacity: 1, shadow: 'none', letterSpacing: 0, font: 'Segoe UI', options: { items: [], layout: 'grid', iconSize: 34, showLabels: true, title: 'フォルダ', bgOpacity: 0.5 } },
    { id: 'w4', type: 'switcher', display: 0, x: 50, y: 92, size: 13, color: '#fff', opacity: 1, shadow: 'none', letterSpacing: 0, font: 'Segoe UI', options: { items: ['名前変更対象', '削除対象'], target: 'icons' } },
  ],
  settings: {
    language: 'ja',
    currentIconMode: '', iconAutoRestore: '削除対象',
    // まだ統合前のふりをする -> 起動時マイグレーションの検証になる
    layouts: [
      { name: '昼プリセット', wallpapers: wallA, widgets: [{ id: 'w1' }] },
      // どの現行ウィジェットとも id が一致しない (テーマ適用などで id が総入れ替えされた想定)。
      // 移行が「一致ゼロ」を「ウィジェット連動・全部隠す」と誤解釈しないことの検査用
      { name: '幽霊プリセット', wallpapers: wallB, widgets: [{ id: 'th-old-ghost' }] },
    ],
    scenes: {
      enabled: true,
      defaultIcons: '削除対象',
      rules: [
        // 無効なルールを先頭に置く: 移行時に飛ばされず先取りしてしまうと、
        // 下の有効なルールが同じレイアウトのトリガー枠を奪われて負ける (bug: enabled 無視)
        { trigger: { type: 'battery' }, layout: '昼プリセット', enabled: false },
        { trigger: { type: 'app', apps: ['chrome.exe'] }, layout: '昼プリセット' },
        { icons: '削除対象' },   // layout/trigger なし = モード移行には関与しない。削除時の参照掃除だけ見る
      ],
    },
    iconLayouts: [
      { name: '矛盾モード', savedAt: 1, count: 0, icons: [], hidden: [], on: true, trigger: { type: 'battery' } },
      // 報告された不具合の再現: 何も持たない (壁紙もウィジェットも無い) モードが
      // 2 つとも「常に効かせる」のまま起動する。以前はこれが衝突と見なされず、
      // 実際のユーザー環境で 3 つのモードが同時に on: true のまま残っていた
      { name: '裸モードX', savedAt: 1.1, count: 0, icons: [], hidden: [], on: true, trigger: null },
      { name: '裸モードY', savedAt: 1.2, count: 0, icons: [], hidden: [], on: true, trigger: null },
      { name: '壁紙モードA', savedAt: 2, count: 0, icons: [], hidden: [], on: false, trigger: { type: 'time', from: '22:00', to: '06:00' }, wallpapers: wallA, linkWidgets: true, widgetsOn: ['w1'] },
      { name: '壁紙モードB', savedAt: 3, count: 0, icons: [], hidden: [], on: false, trigger: null, wallpapers: wallB },
      { name: '名前変更対象', savedAt: 4, count: 0, icons: [], hidden: [], on: false, trigger: null },
      { name: '削除対象', savedAt: 5, count: 0, icons: [], hidden: [], on: false, trigger: null },
    ],
    scheduleEnabled: false,
  },
}, {});

// ---------------- C. 実起動検査 (シーン無効の構成) ----------------
// マスタースイッチが切ってあるとき、ルールが 1 つも条件へ移行されないことだけを見る
runSelftest('C: シーン無効の構成', {
  version: 2,
  wallpapers: { default: { type: 'custom', value: { kind: 'solid', colors: ['#141821'] }, dim: 0, blur: 0 }, byDisplay: {} },
  widgets: [],
  settings: {
    language: 'ja',
    currentIconMode: '', iconAutoRestore: '',
    layouts: [],
    scenes: { enabled: false, rules: [{ trigger: { type: 'app', apps: ['chrome.exe'] }, layout: '無効プリセット' }] },
    iconLayouts: [{ name: '無効プリセット', savedAt: 1, count: 0, icons: [], hidden: [], on: false, trigger: null }],
    scheduleEnabled: false,
  },
}, { WW_SELFTEST_CASE: 'scenes-disabled' });

// ---------------- D. 実起動検査 (統合済みの構成) ----------------
// modesUnified が最初から true (=ほとんどの実ユーザーと同じ状態) でも、
// 「毎回直す」掃除がちゃんと動くことを見る。これを既定の構成 (B) だけに
// 頼っていると、B は毎回「未統合→初回移行」経路しか通らないため、
// この不具合 (統合済みだと掃除ごと丸ごと飛ばされる) を検出できない
runSelftest('D: 統合済みの構成', {
  version: 2,
  wallpapers: { default: { type: 'custom', value: { kind: 'solid', colors: ['#141821'] }, dim: 0, blur: 0 }, byDisplay: {} },
  widgets: [],
  settings: {
    language: 'ja',
    currentIconMode: '', iconAutoRestore: '',
    modesUnified: true,
    layouts: [],
    scenes: { enabled: false, rules: [] },
    iconLayouts: [
      { name: '裸モードX', savedAt: 1, count: 0, icons: [], hidden: [], on: true, trigger: null },
      { name: '裸モードY', savedAt: 2, count: 0, icons: [], hidden: [], on: true, trigger: null },
    ],
    scheduleEnabled: false,
  },
}, { WW_SELFTEST_CASE: 'already-unified' });

console.log(fail ? `apptest: ${fail} 部で失敗` : 'apptest: 全部 PASS');
process.exit(fail ? 1 : 0);
