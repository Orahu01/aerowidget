// アイコン復元の計画 (planMoves / unparkRows) の机上テスト。
// デスクトップには一切書き込まない。画面判定は全部偽物を注入する。
//
// 実行: node scripts/plantest.js
'use strict';

const icons = require('../src/main/icons');

let pass = 0, fail = 0;
function eq(label, got, want) {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) { pass++; return; }
  fail++;
  console.log(`✗ ${label}\n    got : ${g}\n    want: ${w}`);
}

// ---- 偽の画面: モニタ1 = (0,0)-(1000,800), モニタ2 = (1000,200)-(2000,800)
//      仮想画面の原点は (0,0)。左上 1000x200 の右上… ではなく (1000,0)-(2000,200) が死角
function mkEnv(origin) {
  const isOff = (sx, sy) => {
    const inM1 = sx >= 0 && sx < 1000 && sy >= 0 && sy < 800;
    const inM2 = sx >= 1000 && sx < 2000 && sy >= 200 && sy < 800;
    return !(inM1 || inM2);
  };
  return {
    origin,
    isOff,
    slots: (n) => Array.from({ length: n }, (_, i) => ({ x: 1000 + i * 130, y: 0 })),
    freeCells: (n, taken) => {
      const out = [];
      for (let y = 0; y < 800 && out.length < n; y += 126) {
        for (let x = 0; x < 1000 && out.length < n; x += 130) {
          const k = Math.round(x / 130) + ',' + Math.round(y / 126);
          if (taken && taken.has(k)) continue;
          if (taken) taken.add(k);
          out.push({ x, y });
        }
      }
      return out;
    },
  };
}

// ================================================================
// 1. 同じモニタ構成なら、保存どおりの位置に戻る
{
  const env = mkEnv({ x: 0, y: 0 });
  const want = [{ name: 'A', x: 10, y: 20 }, { name: 'B', x: 140, y: 20 }];
  const plan = icons.planMoves(want, [], { x: 0, y: 0 }, {}, [], env);
  eq('同構成: そのまま', plan.moves, [{ name: 'A', x: 10, y: 20 }, { name: 'B', x: 140, y: 20 }]);
  eq('同構成: 退避なし', plan.parked, []);
}

// 2. 原点がずれたら差分を引き直す (タブレットを抜いて原点が (‑500,0) -> (0,0) になった等)
{
  const env = mkEnv({ x: 0, y: 0 });
  // 保存時は原点 (-500, 0)。アイコンは listview 座標 (510, 20) = 画面座標 (10, 20)
  const want = [{ name: 'A', x: 510, y: 20 }];
  const plan = icons.planMoves(want, [], { x: -500, y: 0 }, {}, [], env);
  eq('原点ずれ: 画面上の同じ場所へ', plan.moves, [{ name: 'A', x: 10, y: 20 }]);
}

// 3. 原点情報が無い古いデータは「今と同じ」とみなす (今までと同じ動き)
{
  const env = mkEnv({ x: 0, y: 0 });
  const want = [{ name: 'A', x: 10, y: 20 }];
  const plan = icons.planMoves(want, [], undefined, {}, [], env);
  eq('原点なし: 従来どおり', plan.moves, [{ name: 'A', x: 10, y: 20 }]);
}

// 4. 保存座標が今の画面に無い -> 控えてある元位置へ
{
  const env = mkEnv({ x: 0, y: 0 });
  const want = [{ name: 'A', x: 1500, y: 0 }];     // (1000,0)-(2000,200) は死角
  const home = { A: { x: 100, y: 100, ox: 0, oy: 0 } };
  const plan = icons.planMoves(want, [], { x: 0, y: 0 }, home, [], env);
  eq('死角座標: 元位置に救出', plan.moves, [{ name: 'A', x: 100, y: 100 }]);
  eq('救出数', plan.rescued, 1);
}

// 5. 元位置も無ければ空きセルへ (見えなくならないことが最優先)
{
  const env = mkEnv({ x: 0, y: 0 });
  const want = [{ name: 'A', x: 1500, y: 0 }];
  const plan = icons.planMoves(want, [], { x: 0, y: 0 }, {}, [], env);
  eq('救出先なし: 空きセルへ', plan.moves, [{ name: 'A', x: 0, y: 0 }]);
  eq('セル行き数', plan.celled, 1);
}

// 6. home 自体も記録時の原点から引き直す
{
  const env = mkEnv({ x: 0, y: 0 });
  const want = [{ name: 'A', x: 1500, y: 0 }];
  // home は原点 (-500,0) 時代に記録した (600,100) = 画面座標 (100,100)
  const home = { A: { x: 600, y: 100, ox: -500, oy: 0 } };
  const plan = icons.planMoves(want, [], { x: 0, y: 0 }, home, [], env);
  eq('home の原点補正', plan.moves, [{ name: 'A', x: 100, y: 100 }]);
}

// 7. 隠す指定が最優先。退避スロットに並ぶ
{
  const env = mkEnv({ x: 0, y: 0 });
  const want = [{ name: 'A', x: 10, y: 20 }, { name: 'B', x: 140, y: 20 }];
  const plan = icons.planMoves(want, ['B'], { x: 0, y: 0 }, {}, [], env);
  eq('隠す優先: 表示は A だけ', plan.moves, [{ name: 'A', x: 10, y: 20 }]);
  eq('隠す優先: B は死角へ', plan.parked, [{ name: 'B', x: 1000, y: 0 }]);
}

// 8. スナップに無い現存アイコンのセルには割り込まない
{
  const env = mkEnv({ x: 0, y: 0 });
  const want = [{ name: 'A', x: 1500, y: 0 }];     // 救出が必要
  const stay = [{ name: 'Z', x: 0, y: 0 }];        // 先頭セルは Z が使用中
  const plan = icons.planMoves(want, [], { x: 0, y: 0 }, {}, stay, env);
  eq('先客がいるセルは避ける', plan.moves, [{ name: 'A', x: 130, y: 0 }]);
}

// 9. 複数の救出が同じセルに重ならない
{
  const env = mkEnv({ x: 0, y: 0 });
  const want = [{ name: 'A', x: 1500, y: 0 }, { name: 'B', x: 1600, y: 0 }];
  const plan = icons.planMoves(want, [], { x: 0, y: 0 }, {}, [], env);
  const cells = plan.moves.map(m => m.x + ',' + m.y);
  eq('救出先が重複しない', new Set(cells).size, cells.length);
}

// 10. unparkRows: 原点を引き直し、死角の分だけ home へ直す
{
  // このテストだけは本物の画面判定を使う (今の実構成でも壊れないことの確認)
  const o = icons.origin();
  const rows = [{ name: 'A', x: 100, y: 100 }];
  const out = icons.unparkRows(rows, { x: o.x - 40, y: o.y }, {});
  eq('unparkRows: 原点差分 40 を引き直す', [{ name: out[0].name, x: out[0].x, y: out[0].y }],
    [{ name: 'A', x: 60, y: 100 }]);
}

// ================================================================
// 11. モニタ切断シナリオ: メインとサブ両方にアイコンを置いたモードを、
//     サブを外した状態で適用するとどうなるか
{
  // 接続中: モニタ1 (0,0)-(1000,800) + モニタ2 (1000,0)-(2000,800)。原点 (0,0)
  // 切断後: モニタ1 だけ。モニタ2 の領域 (x>=1000) は全部死角になる
  const envDisconnected = {
    origin: { x: 0, y: 0 },
    isOff: (sx, sy) => !(sx >= 0 && sx < 1000 && sy >= 0 && sy < 800),
    slots: (n) => Array.from({ length: n }, (_, i) => ({ x: 1200 + i * 130, y: 0 })),
    freeCells: (n, taken) => {
      const out = [];
      for (let y = 0; y < 800 && out.length < n; y += 126) {
        for (let x = 0; x < 1000 && out.length < n; x += 130) {
          const k = Math.round(x / 130) + ',' + Math.round(y / 126);
          if (taken && taken.has(k)) continue;
        if (taken) taken.add(k);
          out.push({ x, y });
        }
      }
      return out;
    },
  };
  // モード: メインに A、サブに B と C (保存時は両モニタ接続、原点 (0,0))
  const mode = [
    { name: 'A', x: 100, y: 100 },     // メイン
    { name: 'B', x: 1200, y: 100 },    // サブ (いまは死角)
    { name: 'C', x: 1500, y: 300 },    // サブ (いまは死角)
  ];
  // B は最後にメインで見えていたことがある (home あり)。C の home もサブ -> 使えない
  const home = {
    B: { x: 300, y: 500, ox: 0, oy: 0 },
    C: { x: 1400, y: 200, ox: 0, oy: 0 },
  };
  const plan = icons.planMoves(mode, [], { x: 0, y: 0 }, home, [], envDisconnected);
  const at = (n) => plan.moves.find(m => m.name === n);
  eq('切断: メインの A はそのまま', { x: at('A').x, y: at('A').y }, { x: 100, y: 100 });
  eq('切断: B は最後に見えていたメインの場所へ', { x: at('B').x, y: at('B').y }, { x: 300, y: 500 });
  eq('切断: C はメインの空きセルへ (消えない)', envDisconnected.isOff(at('C').x, at('C').y), false);
  eq('切断: 全員どこかに見える', plan.moves.length, 3);

  // 12. サブをつなぎ直して同じモードを適用 -> B も C もサブの元の位置へ帰る
  const envReconnected = {
    ...envDisconnected,
    isOff: (sx, sy) => !((sx >= 0 && sx < 1000 && sy >= 0 && sy < 800)
                      || (sx >= 1000 && sx < 2000 && sy >= 0 && sy < 800)),
  };
  const plan2 = icons.planMoves(mode, [], { x: 0, y: 0 }, home, [], envReconnected);
  const at2 = (n) => plan2.moves.find(m => m.name === n);
  eq('再接続: B はサブの保存位置へ帰る', { x: at2('B').x, y: at2('B').y }, { x: 1200, y: 100 });
  eq('再接続: C もサブの保存位置へ帰る', { x: at2('C').x, y: at2('C').y }, { x: 1500, y: 300 });
}

// ================================================================
// 13. モニタの取り違え: display.id は再起動で振り直される。
//     鍵 (機種名+解像度) で判定していれば、再起動しても消えないこと。
//     5.9.18 は id だけで判定していたため、再起動で全ウィジェットが消えた。
{
  // 壁紙レンダラの mine() と同じ判定
  const mine = (w, DISPLAY, DISPLAY_KEY) => {
    if (w.displayKey) return w.displayKey === DISPLAY_KEY;
    return (w.display || 0) === DISPLAY;
  };
  const KEY0 = 'PX7 Prime|2328x1310';
  const KEY1 = 'DELL P2418D|1048x1863';

  // 再起動前に保存されたウィジェット
  const a = { displayKey: KEY0, display: 0, displayId: '3576360390' };  // メイン
  const b = { displayKey: KEY1, display: 1, displayId: '3301086848' };  // サブ
  const old = { display: 0 };                                          // 鍵も id も無い旧データ

  // 再起動後: id は別物に振り直されたが、鍵は同じ
  eq('再起動後もメインの担当', mine(a, 0, KEY0), true);
  eq('再起動後もサブの担当', mine(b, 1, KEY1), true);
  eq('メインの画面はサブの分を描かない', mine(b, 0, KEY0), false);
  eq('鍵の無い旧データは番号で拾う', mine(old, 0, KEY0), true);

  // 本当に外したモニタは、やはり表示されない
  eq('未接続のモニタの分は描かれない', mine(b, 0, KEY0) || mine(b, 1, 'その他|1x1'), false);
}

// ================================================================
// 14. 退避スロットの衝突回避: 別のアイコンが既にスロット0 (1000,0) を
//     占有している場合、新しく隠すアイコンはスロット0を避けてスロット1 (1130,0) へ行く
{
  const env = {
    origin: { x: 0, y: 0 },
    isOff: (sx, sy) => !(sx >= 0 && sx < 1000 && sy >= 0 && sy < 800),
    slots: (n) => Array.from({ length: n }, (_, i) => ({ x: 1000 + i * 130, y: 0 })),
    freeCells: () => [],
  };
  const stayOff = [{ name: 'HiddenAlready', x: 1000, y: 0 }];
  const plan = icons.planMoves([], ['Z'], { x: 0, y: 0 }, {}, [], env, stayOff);
  eq('退避スロット衝突回避: スロット0を避けてスロット1へ置く',
    plan.parked, [{ name: 'Z', x: 1130, y: 0 }]);
}

// ================================================================
// 15. 実グリッド検出 (detectGrid): 102x98 グリッド + 外れ値 1 個でも位相まで復元できる
{
  const rows = [
    { name: 'A', x: 1467, y: 363 },
    { name: 'B', x: 1467, y: 461 },
    { name: 'C', x: 1569, y: 363 },
    { name: 'D', x: 1569, y: 461 },
    { name: 'E', x: 1773, y: 559 },
    { name: 'Outlier', x: 1500, y: 400 },
  ];
  eq('実グリッド検出: dx/dy と開始位相を検出する',
    icons.detectGrid(rows), { dx: 102, dy: 98, startX: 39, startY: 69 });
}

// ================================================================
// 16. 3モニタ構成の退避スロット: 仮想画面外へはみ出さず y=0 ではなく実グリッド (69) に乗る
{
  const mons = [
    { l: -1440, t: -361, r: 0, b: 2199 },
    { l: 0, t: 0, r: 2560, b: 1440 },
    { l: 327, t: 1440, r: 2247, b: 2640 },
  ];
  const offFn = (sx, sy) => !mons.some(m => sx >= m.l && sx < m.r && sy >= m.t && sy < m.b);
  const grid = { dx: 102, dy: 98, startX: 39, startY: 69 };
  const box = { ox: -1440, oy: -361, vw: 4000, vh: 3001 };
  const slots = icons.parkingSlots(200, grid, offFn, box);
  eq('3モニタ退避スロット: 最初のスロットが実グリッド (1467, 69)', slots[0], { x: 1467, y: 69 });
  eq('3モニタ退避スロット: 全スロットが仮想画面内に収まり四隅も死角',
    slots.every(s => s.x >= 0 && s.y >= 0 && s.x + 102 <= 4000 && s.y + 98 <= 3001
      && icons.isCellOffScreen(s.x, s.y, box.ox, box.oy, 102, 98, offFn)),
    true);
}

// ================================================================
// 17. スナップ座標での退避衝突回避: cellKey 境界跨ぎでも近接スロットをスキップする
{
  const env = {
    origin: { x: -1440, y: -361 },
    isOff: (sx, sy) => sy < 0,
    slots: () => [
      { x: 1560, y: 0 },
      { x: 1569, y: 69 },
      { x: 1671, y: 69 },
    ],
    freeCells: () => [],
  };
  const stayOff = [{ name: 'SnappedHidden', x: 1569, y: 69 }];
  const plan = icons.planMoves([], ['Escaped'], env.origin, {}, [], env, stayOff, { dx: 102, dy: 98, startX: 39, startY: 69 });
  eq('スナップ座標の近接衝突回避: 既退避セル (1569,69) と重なる枠を避けて (1671,69) を選ぶ',
    plan.parked, [{ name: 'Escaped', x: 1671, y: 69 }]);
}

// ================================================================
// 18. 4隅判定 (isCellOffScreen): 左上は死角でも下端がモニタへ1pxでもはみ出していれば表示扱い
{
  const isOff = (sx, sy) => !(sx >= 0 && sx < 2560 && sy >= 0 && sy < 1440);
  // ox=-1440, oy=-361, lx=1500, ly=265 -> sx=60, sy=-96, 下端 sy+97=+1 (画面内)
  eq('4隅判定: モニタ上端へはみ出したセルは完全画面外ではない',
    icons.isCellOffScreen(1500, 265, -1440, -361, 102, 98, isOff), false);
  // ly=69 -> sx=60, sy=-292, 下端 sy+97=-195 (完全画面外)
  eq('4隅判定: セル全体が死角なら完全画面外',
    icons.isCellOffScreen(1500, 69, -1440, -361, 102, 98, isOff), true);
}

console.log(fail ? `\n${fail} 件失敗 / ${pass + fail} 件` : `全 ${pass} 件 PASS`);
process.exit(fail ? 1 : 0);
