// リファイン後の回帰テスト: 無限 FEVER・ノー ADD ボーナス・ポーズ抜け道・World 1 リトライ・GAMBIT・BGM 曲データ等
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Game } from '../js/game.js';
import { CONFIG } from '../js/config.js';
import { composeConfig } from '../js/gambit.js';
import { Slot } from '../js/slot.js';
import { SWEET_MELODIES, DEFAULT_SWEET_MELODY } from '../js/melodies.js';
import { analyzeStage } from '../js/review.js';

const here = dirname(fileURLToPath(import.meta.url));
const stages = JSON.parse(readFileSync(join(here, '..', 'levels', 'stages.json'), 'utf8'));
const mem = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) }; };

test('st.chain に上限があり、FEVER 中に多数消しても終了後は倍率が半減して即再発動しない', () => {
  const g = new Game(stages, CONFIG, mem());
  g.newRun(0);
  g.stage.board = [5, 5, 1, 9, 2, 8, 3, 7, 4, 6, 5, 5, 1, 9, 2, 8, 3, 7, 4, 6, 5, 5, 1, 9];
  g.stage.chain = 8;
  let t = 10000;
  // 9 連鎖目で FEVER 開始、さらに 8 ペア消しても chain は上限 9 のまま
  for (let k = 0; k < 9; k++) {
    g.tap(k * 2, t);
    g.tap(k * 2 + 1, t);
    t += 500;
  }
  assert.equal(g.inFever, true);
  assert.equal(g.stage.chain, 9);
  const end = g.tick(g.stage.fever.until + 1);
  assert.equal(end[0].type, 'feverEnd');
  assert.equal(g.stage.chain, 4);
  assert.equal(g.multiplier, 5);
  // 次の 1 手で即 FEVER に戻らない
  const next = g.tap(18, g.stage.fever?.until ?? t + 30000).concat(g.tap(19, t + 30000));
  assert.ok(!next.some((e) => e.type === 'feverStart'));
});

test('ノー ADD クリアでプレイ得点 ×3.0、1 回 ADD で ×1.5 のプラスボーナスが付き、FEVER 中の ADD は FEVER を終了する', () => {
  const g0 = new Game(stages, CONFIG, mem());
  g0.newRun(0);
  g0.stage.specials = {};
  g0.stage.board = [5, 5, 1, 9];
  g0.tap(0, 1000); g0.tap(1, 1000);
  const c0 = g0.tap(2, 1200).concat(g0.tap(3, 1200)).find((e) => e.type === 'stageClear');
  assert.equal(c0.addClearMult, 3.0);
  assert.equal(c0.addClearBonus, Math.round(c0.playScore * 2.0));

  const g1 = new Game(stages, CONFIG, mem());
  g1.newRun(0);
  g1.stage.fever = { until: 50000, startedAt: 10000 };
  const addEvs = g1.useAdd(15000);
  assert.ok(addEvs.some((e) => e.type === 'feverEnd' && e.reason === 'add'));
  assert.equal(g1.inFever, false);
  assert.ok(g1.stage.cellsAdded > 0);
  g1.stage.specials = {};
  g1.stage.board = [5, 5];
  const c1 = g1.tap(0, 16000).concat(g1.tap(1, 16000)).find((e) => e.type === 'stageClear');
  assert.equal(c1.addClearMult, 1.5);
  assert.equal(c1.addClearBonus, Math.round(c1.playScore * 0.5));
});

test('pause / resume は経過時間だけ平行移動し、FEVER 延長やゲージ全回復の抜け道にならない', () => {
  const g = new Game(stages, CONFIG, mem());
  g.newRun(0);
  g.stage.board = [5, 5, 1, 9, 2, 8];
  g.tap(0, 1000); g.tap(1, 1000);
  g.stage.fever = { until: 3000, startedAt: 1000 }; // 残り 2000ms
  g.pause(2000);                                    // 残り 1000ms の時点でポーズ
  g.resume(12000);                                  // 10 秒後に再開
  assert.equal(g.stage.fever.until, 13000);         // 残り 1000ms のまま(5000ms に増えない)
  assert.equal(g.stage.lastRemoveAt, 11000);        // 1000ms 経過した状態を維持(FAST 悪用不可)
});

test('World 1 面目の Retry で worldStart が再発火しない(ROGUE GAMBIT 重複・CLASSIC 投資消失の防止)', () => {
  // ROGUE
  const gr = new Game(stages, CONFIG, mem());
  gr.setMode('rogue');
  gr.newRun(0);
  gr.run.gambitOffer = ['blaze', 'midas', 'drain'];
  gr.chooseGambit('blaze', 1000);
  gr.giveUp();
  const rev = gr.retryStage(2000);
  assert.ok(!rev.some((e) => e.type === 'gambit'));
  assert.deepEqual(gr.gambitList.map((x) => x.id), ['blaze']);

  // CLASSIC: World 2 で bonusAdds を受け取った後、Stage 6 で失敗して Retry しても消えない
  const gc = new Game(stages, CONFIG, mem());
  gc.setMode('classic');
  gc.newRun(5);
  gc.run.investAdds = 2;
  gc.startStage();
  assert.equal(gc.run.bonusAdds, 2);
  assert.equal(gc.stage.addsLeft, CONFIG.classic.addsPerStage + 2);
  gc.giveUp();
  gc.retryStage();
  assert.equal(gc.run.bonusAdds, 2);
  assert.equal(gc.stage.addsLeft, CONFIG.classic.addsPerStage + 2);
});

test('GAMBIT: SNIPER + SLANT は順序に依らず合成され、DRAIN と IGNITE(HARD) も正しく効く', () => {
  const a = composeConfig(CONFIG, ['sniper', 'slant']);
  const b = composeConfig(CONFIG, ['slant', 'sniper']);
  assert.equal(a.difficulty.diagonalGapPerCell, b.difficulty.diagonalGapPerCell);
  assert.equal(a.difficulty.diagonal, b.difficulty.diagonal);
  const drain = composeConfig(CONFIG, ['drain']);
  assert.equal(drain.perks.digitFeverExtendMs, 2000);
  const hardIgnite = composeConfig(CONFIG, ['ignite'], { hard: true });
  assert.equal(hardIgnite.hard.addsPerStage, 0);
});

test('CLASSIC の感想戦で Chain の文言が出ず、melodies.js は全曲 8 小節・重複ゼロ', () => {
  const g = new Game(stages, CONFIG, mem());
  g.setMode('classic');
  g.newRun(0);
  g.useAdd(1000);
  const a = analyzeStage(g.cfg, g.stage.history, { classic: true });
  assert.ok(!a.moves[0].text.includes('チェーン'));

  assert.equal(DEFAULT_SWEET_MELODY, 'ours');
  for (const [k, m] of Object.entries(SWEET_MELODIES)) {
    assert.equal(m.length, 128, `${k} は 8 小節(128 step)`);
    const sorted = [...m.notes].sort((x, y) => x[0] - y[0]);
    for (let i = 1; i < sorted.length; i++) {
      assert.ok(sorted[i][0] >= sorted[i - 1][0] + sorted[i - 1][2], `${k} note overlap`);
    }
  }
});

test('SLOT: BONUS 持ち越しフラグが保存・復元され、持ち越し中は BET 変更不可', () => {
  const slot = new Slot(CONFIG.slot);
  slot.setBet(5);
  slot.flag = { role: 'big' };
  slot.lastResult = { missed: true };
  assert.equal(slot.betLocked, true);
  slot.setBet(100);
  assert.equal(slot.bet, 5);
  const slot2 = new Slot(CONFIG.slot);
  slot2.restore(JSON.parse(JSON.stringify(slot.toJSON())));
  assert.deepEqual(slot2.flag, { role: 'big' });
  assert.equal(slot2.betLocked, true);
});

test('CSS: body に付与されるクラス(fever/slot 等)と非限定セレクタが衝突しない', () => {
  const css = readFileSync(new URL('../css/style.css', import.meta.url), 'utf8');
  const bodyClasses = ['fever', 'slot', 'classic', 'hard', 'rogue', 'skill', 'vs', 'color-pairs'];
  const re = new RegExp(`(?:^|[},\\s])\\.(${bodyClasses.join('|')})(?![\\w-])`, 'gm');
  const hits = [...css.matchAll(re)].map((m) => m[0].trim());
  assert.deepEqual(hits, [], `body クラスと衝突するセレクタが存在: ${hits.join(', ')}`);
});
