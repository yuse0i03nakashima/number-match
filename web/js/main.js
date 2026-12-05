// 起点。面データを読み、Game / Renderer / FX / Sound / Music をつなぐ。

import { CONFIG } from './config.js';
import { VsLink, makeCode, normalizeCode, pickBoard, makeSetup, stageDefFrom } from './vs.js';
import { makeDailyStage, formatDailyShare } from './daily.js';
import { SWEET_MELODIES, DEFAULT_SWEET_MELODY } from './melodies.js';
import { composeConfig } from './gambit.js';
import { Game } from './game.js';
import { Renderer } from './render.js';
import { FX, heatColor, PALETTE } from './fx.js';
import { Sound, vibrate } from './audio.js';
import { Music } from './music.js';
import { analyzeStage } from './review.js';
import { Slot } from './slot.js';
import { SlotView } from './slotview.js';
import { WIDTH, validPairs } from './rules.js';

const fmt = (n) => n.toLocaleString('en-US');
const pad2 = (n) => String(n).padStart(2, '0');

async function boot() {
  const res = await fetch('levels/stages.json');
  const stages = await res.json();

  let game = new Game(stages, CONFIG);      // VS / DAILY 中は一時 Game に差し替える
  const mainGame = game;
  const ui = new Renderer(document);
  const fx = new FX(document.getElementById('fx'), CONFIG.fx);
  const sound = new Sound(CONFIG.audio.masterVolume);

  // BGM は WebAudio で合成(music.js)。メニューで ON / OFF を切り替える
  const cand = SWEET_MELODIES[CONFIG.bgm.sweetMelody] ?? SWEET_MELODIES[DEFAULT_SWEET_MELODY];
  const synth = new Music({
    volume: CONFIG.bgm.synthVolume,
    tonic: CONFIG.bgm.tonic,
    bpm: CONFIG.bgm.bpm,
    sweetBpm: cand.bpm ?? CONFIG.bgm.sweetBpm,
    sweetMelody: cand.notes,
    sweetMelodyLen: cand.length,
    sweetProgression: cand.progression,
    sweetStyle: cand.style,
    sweetTonic: cand.tonic,
  });
  const loadBgmMode = () => {
    try {
      const v = localStorage.getItem('numbermatch.bgmMode');
      return v === 'synth' || v === 'off' ? v : CONFIG.bgm.mode;
    } catch { return CONFIG.bgm.mode; }
  };
  const bgm = {
    mode: loadBgmMode(),
    get active() { return this.mode === 'synth' ? synth : null; },
    attach(ctx, dest) { synth.attach(ctx, dest); },
    play() { this.active?.play(); },
    stop(fade) { synth.stop(fade); },
    resync() { synth.resync(); },
    setHeat(h) { synth.setHeat(h); },
    setFever(on) { synth.setFever(on); },
    setSong(name) { synth.setSong(name); },
    songFor(stageIndex) { const order = CONFIG.bgm.songs; return order[stageIndex % order.length]; },
    duck(on) { synth.duck(on); },
    level() { return this.active ? this.active.level() : 0; },
    cycle() {
      this.mode = this.mode === 'synth' ? 'off' : 'synth';
      try { localStorage.setItem('numbermatch.bgmMode', this.mode); } catch { /* 無視 */ }
      this.stop(0.2);
    },
    get label() { return this.mode === 'synth' ? 'ON' : 'OFF'; },
  };

  // スロット(SLOT タブ)
  const slot = new Slot(CONFIG.slot);
  slot.restore(game.slotStats);
  const slotEl = document.getElementById('slot');
  let slotActive = false;
  let titleTab = (() => { try { return localStorage.getItem('numbermatch.tab') || game.mode; } catch { return game.mode; } })();
  const slotView = new SlotView(slotEl, { slot, game, fx, sound, vibrate, onMenu: () => showSlotMenu(), onBet: () => showBetPicker() });

  function showBetPicker() {
    if (slot.betLocked) { ui.toast('BONUS 中は賭け枚数を変更できません', 2000); return; }
    const chips = CONFIG.slot.bets.map((b) => `<button class="btn btn-ghost chip ${slot.bet === b ? 'on' : ''}" data-bet="${b}" ${game.coins < b ? 'disabled' : ''}>${fmt(b)}</button>`).join('');
    const card = ui.showOverlay(`
      <div class="eyebrow">slot · bet</div>
      <h1>賭け枚数</h1>
      <div class="ja">所持コイン ${fmt(game.coins)}。5枚以上で5ライン、3〜4枚で横3ライン、1〜2枚は中段のみ有効です。</div>
      <div class="chips">${chips}<button class="btn btn-ghost chip" data-bet="max" ${game.coins < 1 ? 'disabled' : ''}>MAX (${fmt(game.coins)})</button></div>
      <div class="bet-input"><input type="number" id="bet-input" min="1" max="${Math.max(1, game.coins)}" step="1" value="${slot.bet}" inputmode="numeric"><button class="btn btn-primary" id="bet-ok">決定</button></div>
      <div class="actions"><button class="btn btn-ghost" id="ov-back">戻る</button></div>`);
    const apply = (b) => { slot.setBet(Math.min(Math.max(1, b), Math.max(1, game.coins))); slotView.renderAll(); ui.hideOverlay(); sound.select(); };
    card.querySelectorAll('[data-bet]').forEach((b) => b.addEventListener('click', () => apply(b.dataset.bet === 'max' ? game.coins : Number(b.dataset.bet))));
    card.querySelector('#bet-ok').onclick = () => apply(Number(card.querySelector('#bet-input').value) || 1);
    card.querySelector('#ov-back').onclick = () => ui.hideOverlay();
  }
  function showSlot() {
    ensureAudio();
    ui.hideOverlay();
    slotActive = true; titleShown = false;
    app.hidden = true;
    fx.setCalm(false); document.body.classList.remove('classic');
    slotView.enter();
  }
  function leaveSlot() {
    slotView.leave();
    slotActive = false;
    app.hidden = false;
    applyMode();
    ui.fitCells();
    ui.alignGrid();
  }
  function showSlotMenu() {
    if (slot.spinning || slotView.isAnimating) return;
    const card = ui.showOverlay(`
      <div class="eyebrow">slot</div>
      <h1>メニュー</h1>
      <div class="ja">所持コイン ${fmt(game.coins)}。BONUS の当選は揃えるまで持ち越されます。</div>
      <div class="actions">
        <button class="btn btn-primary" id="ov-back">ゲームに戻る</button>
        <button class="btn btn-ghost" id="ov-sound">効果音: ${sound.enabled ? 'ON' : 'OFF'}</button>
        <button class="btn btn-ghost" id="ov-bgm">BGM: ${bgm.label}</button>
        <button class="btn btn-ghost" id="ov-title">タイトルへ戻る</button>
      </div>`);
    card.querySelector('#ov-back').onclick = () => ui.hideOverlay();
    card.querySelector('#ov-sound').onclick = () => { ensureAudio(); sound.setEnabled(!sound.enabled); soundLabel(); showSlotMenu(); };
    card.querySelector('#ov-bgm').onclick = () => { ensureAudio(); bgm.cycle(); showSlotMenu(); };
    card.querySelector('#ov-title').onclick = () => { leaveSlot(); showTitle(); };
  }

  let fxScale = 1;
  function applyMode() {
    const on = game.classic;
    const c = CONFIG.classic;
    synth.setCalm(on ? { bpm: c.bpm, maxLayers: c.maxLayers, volume: c.synthVolume, feverCalm: c.feverCalm } : null);
    fxScale = on ? c.fxScale : 1;
    fx.setCalm(on);
    document.body.classList.toggle('classic', on);
    document.body.classList.toggle('hard', game.hard);
    document.body.classList.toggle('rogue', game.rogue);
  }
  const THEME_META_COLOR = { midnight: '#0c0d11', cyber: '#060812', matcha: '#0c120e', sunset: '#140b0e', ivory: '#f4f1ea' };
  function applyCustomize() {
    const u = mainGame.unlocks;
    const theme = u.theme || 'midnight';
    document.body.dataset.theme = theme;
    document.body.classList.toggle('color-pairs', !!u.colorPairs);
    fx.setLight(theme === 'ivory');
    sound.setPack(u.sound || 'synth');
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', THEME_META_COLOR[theme] ?? '#0c0d11');
  }
  const ensureAudio = () => { if (sound.ensure()) bgm.attach(sound.ctx, sound.comp); };

  // 拍に合わせて背景を脈打たせる(値が変わったときだけ CSS 変数を更新して負荷を抑える)
  let lastBeat = '';
  (function beat() {
    const v = bgm.level().toFixed(2);
    if (v !== lastBeat) {
      lastBeat = v;
      document.documentElement.style.setProperty('--beat', v);
    }
    requestAnimationFrame(beat);
  })();

  // タブ非表示・復帰時の安全な一時停止と音声再同期
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      bgm.stop(0.15);
      if (!vs.active && game.stage?.status === 'play') game.pause(Date.now());
    } else {
      if (sound.ctx && sound.ctx.state !== 'running') sound.ctx.resume().catch(() => {});
      bgm.resync();
      if (!vs.active && !overlayOpen() && !titleShown && game.stage?.status === 'play') game.resume(Date.now());
    }
  });

  const app = document.getElementById('app');
  let busy = false;
  let queuedTap = null;
  let lineStreak = 0;
  let navGen = 0;       // 画面遷移の世代番号(古い非同期演出の割り込みを防ぐ)
  const overlayOpen = () => document.getElementById('overlay').hidden === false;

  // ---------- 確認ダイアログ ----------
  function confirmAction({ eyebrow = 'confirm', title, message, okLabel = '実行する', okClass = 'btn-danger', cancelLabel = 'キャンセル', onOk, onCancel = () => ui.hideOverlay() }) {
    if (game.stage?.status === 'play' && !vs.active) game.pause(Date.now());
    const card = ui.showOverlay(`
      <div class="eyebrow">${eyebrow}</div>
      <h1>${title}</h1>
      <div class="ja">${message}</div>
      <div class="actions">
        <button class="btn ${okClass}" id="ov-ok">${okLabel}</button>
        <button class="btn btn-ghost" id="ov-cancel">${cancelLabel}</button>
      </div>`);
    card.querySelector('#ov-ok').onclick = () => { ui.hideOverlay(); if (game.stage?.status === 'play' && !vs.active) game.resume(Date.now()); onOk(); };
    card.querySelector('#ov-cancel').onclick = () => { if (game.stage?.status === 'play' && !vs.active) game.resume(Date.now()); onCancel(); };
  }

  // ---------- 描き直し ----------
  function redraw(opts = {}) {
    const st = game.stage;
    if (!st) return;
    const flashPairs = st.flashUntil !== null && Date.now() < st.flashUntil ? validPairs(st.board) : null;
    ui.renderBoard(st.board, { selected: st.selected, hintPair: st.hintPair, flashPairs, scopeTile: st.scope?.tile ?? null, specials: st.specials ?? null, ...opts });
    ui.renderHud(game);
    ui.renderQuest(st.quest);
  }
  function soundLabel() {
    document.getElementById('btn-sound-state').textContent = sound.enabled ? '音 ON' : '音 OFF';
  }
  function punch() {
    if (game.classic) return;
    app.classList.remove('punch'); void app.offsetWidth; app.classList.add('punch');
    ui.boardWrap.classList.remove('gridflash'); void ui.boardWrap.offsetWidth; ui.boardWrap.classList.add('gridflash');
  }

  // ---------- 時間 ----------
  setInterval(() => {
    if (document.hidden) return;
    if (titleShown) { bgm.stop(0.35); return; }
    if (slotActive) {
      bgm.setSong('dance');
      bgm.setHeat(slot.bonus ? 0.85 : 0.3);
      bgm.setFever(!!slot.bonus);
      bgm.play();
      bgm.duck(overlayOpen());
      if (slot.bonus && !overlayOpen()) fx.embers(4);
      return;
    }
    if (vs.active) vsTick();
    if (game.stage?.status === 'play' || game.stage?.status === 'clear') {
      bgm.setHeat(game.heat);
      bgm.setFever(game.inFever);
      bgm.play();
    } else {
      bgm.stop(0.4);
    }
    bgm.duck(overlayOpen());
    if (!game.stage || game.stage.status !== 'play' || overlayOpen()) return;
    if (game.inFever && !game.classic) fx.embers(5);
    const now = Date.now();
    const events = game.tick(now);
    if (events.length) handle(events);
    else ui.renderHud(game, now);
  }, 200);
  let titleShown = false;

  // ---------- イベントの振り分け ----------
  async function handle(events) {
    for (const ev of events) {
      switch (ev.type) {
        case 'select': {
          ui.selectCell(ev.pos, game.stage.board);
          sound.select(); vibrate(8);
          break;
        }
        case 'deselect': {
          ui.cellEl(ev.pos)?.classList.remove('selected');
          ui.clearSight();
          sound.deselect();
          break;
        }
        case 'invalid': {
          ui.cellEl(ev.from)?.classList.remove('selected');
          ui.clearSight();
          ui.shakeCell(ev.to);
          sound.invalid(); vibrate([20, 30, 20]);
          break;
        }
        case 'remove': await onRemove(ev); break;
        case 'feverStart': {
          sound.feverStart(); vibrate([60, 40, 60, 40, 150]);
          fx.flash('rgba(240,98,146,0.35)');
          fx.fireworks(5);
          punch();
          fx.floatText(innerWidth / 2, innerHeight * 0.4, 'FEVER!!', { color: PALETTE.rose, size: 42, dy: -40, life: 1.6 });
          fx.floatText(innerWidth / 2, innerHeight * 0.4 + 40, `${game.cfg.fever.durationMs / 1000}秒間 スコア ×${game.cfg.fever.pointMult}`, { color: PALETTE.white, size: 14, dy: -30, life: 1.6 });
          ui.renderHud(game);
          break;
        }
        case 'feverEnd': {
          sound.feverEnd();
          ui.toast(ev.reason === 'add' ? 'ADD により FEVER が終了しました' : `FEVER 終了（チェーン ×${ev.mult.toFixed(1)}）`, 2000);
          ui.renderHud(game);
          break;
        }
        case 'chainDecay': {
          sound.chainDecay();
          ui.renderHud(game);
          if (ev.chain === 0) ui.toast('チェーンが途切れました（×1.0）', 1500);
          break;
        }
        case 'noAdds': ui.toast('ADD の残り回数がありません'); sound.invalid(); break;
        case 'buy': {
          const name = { hint: 'ヒント', add: 'ADD', heart: 'ライフ' }[ev.item];
          sound.lifeGain(); vibrate([20, 30, 20]);
          ui.toast(`${name}を購入しました（−${fmt(ev.price)} コイン / 残り ${fmt(ev.coins)}）`, 2200);
          if (ev.item === 'heart') ui.renderLives(ev.lives, game.cfg.lives.max, { gained: true });
          ui.renderHud(game);
          break;
        }
        case 'noCoins': ui.toast(`コインが足りません（${fmt(ev.price)} 必要 / 所持 ${fmt(ev.coins)}）`, 2200); sound.invalid(); break;
        case 'skillArmed': {
          sound.slotLamp(); vibrate([20, 30, 20]);
          document.body.classList.add('skill');
          ui.toast(ev.skill === 'line'
            ? '消したい行の数字をタップ（空マスでキャンセル）'
            : '消したいペアを 2 つタップ（空マスでキャンセル）', 3600);
          break;
        }
        case 'skillCancel': document.body.classList.remove('skill'); redraw(); ui.toast('キャンセルしました', 1200); break;
        case 'skillSnipe': {
          document.body.classList.remove('skill');
          ui.toast(`SNIPE SHOT −${fmt(ev.price)} コイン（残り ${fmt(ev.coins)}）`, 2000);
          break;
        }
        case 'skillLine': await onSkillLine(ev); break;
        case 'noShop': sound.invalid(); break;
        case 'deadEnd': {
          lineStreak = 0;
          redraw();
          ui.toast(`手詰まりです。＋追加で数字を足してください（残り ${ev.addsLeft} 回）`, 3000);
          sound.stuck(); vibrate([30, 30, 30]);
          break;
        }
        case 'noHints': ui.toast('ヒントの残り回数がありません'); sound.invalid(); break;
        case 'noHint': {
          lineStreak = 0;
          redraw();
          if (ev.blind) ui.toast(`消せるペアも追加回数もありませんでした（−${fmt(ev.penalty)}）`, 3000);
          else if (game.classic) ui.toast('消せるペアがありません。＋追加で数字を足してください', 2400);
          else ui.toast(`消せるペアがありません（−${ev.penalty}、チェーン ×${ev.mult.toFixed(1)}）。＋追加を使ってください`, 2800);
          fx.flash('rgba(239,68,68,0.15)');
          sound.stuck(); vibrate([30, 30, 30]);
          break;
        }
        case 'flash': {
          sound.flash();
          redraw({ flashPairs: ev.pairs });
          for (const [a, b] of ev.pairs) { const ca = ui.cellCenter(a), cb = ui.cellCenter(b); if (ca && cb) fx.flashLine(ca.x, ca.y, cb.x, cb.y, PALETTE.amber, 2); }
          ui.toast(`FLASH: 消せるペア ${ev.pairs.length} 組`, game.cfg.hint.flashMs);
          break;
        }
        case 'flashEnd': redraw(); break;
        case 'scope': {
          sound.scope();
          redraw();
          const c = ui.cellCenter(ev.tile);
          if (c) { fx.ring(c.x, c.y, PALETTE.red, 70); fx.burst(c.x, c.y, { color: PALETTE.red, count: 16, power: 0.6 }); }
          ui.toast(`SCOPE: 光った数字のペアを探してください（残り ${ev.remaining} 組）`, 2600);
          break;
        }
        case 'scopeMiss': {
          sound.scopeMiss(); vibrate([40, 30, 40]);
          fx.flash('rgba(239,68,68,0.2)');
          ui.renderHud(game);
          ui.toast(ev.misses === 1
            ? `不正解です… チェーン −${game.cfg.hint.scopeMissChain}（×${ev.mult.toFixed(1)}）`
            : `2回目の不正解でチェーン半分（×${ev.mult.toFixed(1)}）・SCOPE 終了`, 2200);
          break;
        }
        case 'scopeEnd': {
          if (ev.reason === 'ignored') ui.toast(`光ったマスを使わなかったためチェーン半分（×${ev.mult.toFixed(1)}）`, 2400);
          redraw();
          break;
        }
        case 'add': {
          lineStreak = 0;
          sound.add(); vibrate(25);
          redraw({ addedFrom: ev.addedFrom ?? ev.oldLength });
          if (game.classic) {
            // CLASSIC はチェーンなし
          } else if (ev.stuckBefore && ev.chainBefore > 0) {
            ui.toast(`手詰まりからの追加：チェーン半分維持（×${ev.multBefore.toFixed(1)} → ×${ev.multAfter.toFixed(1)}）`, 2200);
          } else if (ev.chainBefore > 0) {
            ui.toast('消せるペアが残っていたためチェーンが途切れました（×1.0）', 2200);
          }
          requestAnimationFrame(() => ui.boardWrap.scrollTo({ top: ui.boardWrap.scrollHeight, behavior: 'smooth' }));
          break;
        }
        case 'hint': {
          sound.hint();
          redraw();
          ui.toast('ヒント: このペアはスコア半分、チェーンは維持されます', 2000);
          const c = ui.cellCenter(ev.pair[0]);
          if (c) fx.ring(c.x, c.y, PALETTE.amber, 50);
          break;
        }
        case 'stageStart': {
          lineStreak = 0; titleShown = false; queuedTap = null;
          bgm.setSong(bgm.songFor(ev.stageIndex));
          ui.hideOverlay();
          redraw();
          ui.boardWrap.scrollTo({ top: 0 });
          if (ev.invest > 0) ui.toast(`前ワールドの引き継ぎ：開始チェーン +${ev.invest}`, 2400);
          if (ev.bonusAdds > 0) ui.toast(`前ワールドの引き継ぎ：各ステージの ADD +${ev.bonusAdds}`, 2600);
          break;
        }
        case 'quest': {
          ui.renderQuest(ev.quest);
          if (ev.done) {
            sound.digitClear(2); vibrate([30, 40, 80]);
            fx.floatText(innerWidth / 2, innerHeight * 0.3, `クエスト達成！ +${fmt(game.cfg.quest.bonus)}`, { color: PALETTE.green, size: 24, dy: -40, life: 1.8 });
            fx.fireworks(2);
          } else if (ev.failed) {
            ui.toast(`クエスト「${ev.quest.text}」は未達成になりました`, 2000);
          }
          break;
        }
        case 'stageClear':
          if (vs.playing) await onVsClear(ev);
          else if (dailyRun.active) await onDailyClear(ev);
          else await onStageClear(ev);
          break;
        case 'stageFailed':
          if (vs.playing) vsFinish('stuck');
          else if (dailyRun.active) await onDailyFailed(ev);
          else await onStageFailed(ev);
          break;
        case 'runOver':
          if (vs.playing) vsFinish('stuck');
          else if (dailyRun.active) await onDailyFailed(ev);
          else await onRunOver(ev);
          break;
        case 'complete': showComplete(ev); break;
        case 'gambit': showGambit(ev.options, ev.owned); break;
        case 'gambitChosen': ui.toast(`カード「${ev.gambit.name}」を選択しました`, 2400); break;
        default: break;
      }
    }
  }

  const FEVER_COLORS = [PALETTE.rose, PALETTE.amber, PALETTE.purple, PALETTE.white];
  let feverTick = 0;
  async function onRemove(ev) {
    const gen = navGen;
    busy = true;
    // DAILY CHALLENGE の GOLD コインをメイン残高へ即時反映
    if (dailyRun.active && ev.goldCoins > 0) mainGame.addCoins(ev.goldCoins);

    const color = ev.fever ? FEVER_COLORS[feverTick++ % FEVER_COLORS.length] : heatColor(ev.heat);
    const ci = ui.cellCenter(ev.i), cj = ui.cellCenter(ev.j);
    const speedBoost = ev.speed === 'fast' ? 1 : ev.speed === 'quick' ? 0.5 : 0;
    const feverBoost = ev.fever ? 1 : 0;
    const power = 0.8 + ev.heat * 1.4 + speedBoost * 0.5 + feverBoost * 0.6;
    const mx = ci && cj ? (ci.x + cj.x) / 2 : innerWidth / 2;
    const my = ci && cj ? (ci.y + cj.y) / 2 : innerHeight / 2;
    // 浮き文字が重なったり HUD に被ったりしないよう共有 Y カーソルで積み上げる
    let floatY = Math.max(115, my - 30);
    const pushFloat = (text, opts) => {
      fx.floatText(mx, floatY, text, opts);
      floatY = Math.max(84, floatY - 23);
    };

    if (ci && cj) {
      fx.flashLine(ci.x, ci.y, cj.x, cj.y, color, 3 + ev.heat * 3 + speedBoost * 2 + feverBoost * 2);
      fx.trail(ci.x, ci.y, cj.x, cj.y, color, 10 + Math.round(ev.heat * 10 + feverBoost * 12));
      const count = CONFIG.fx.particlesPerRemove + Math.round(ev.heat * 24 + speedBoost * 12 + feverBoost * 24);
      for (const c of [ci, cj]) fx.burst(c.x, c.y, { color, count: Math.round(count * fxScale), power: power * (0.6 + 0.4 * fxScale), size: 3 + speedBoost + feverBoost });
      if (ev.heat > 0.5 || speedBoost > 0 || feverBoost) fx.ring(mx, my, color, 40 + ev.heat * 60 + speedBoost * 30 + feverBoost * 40);
      const target = ui.scoreCenter();
      fx.flyText(mx, my, target.x, target.y, `+${ev.pairPoints}`, { color, size: 18 + ev.heat * 10 + speedBoost * 4 + feverBoost * 6, dur: 0.5 });

      const labels = [...ev.labels];
      if (ev.diffMult !== 1) labels.unshift(`×${ev.diffMult.toFixed(2).replace(/0$/, '')}`);
      if (ev.pathBonus > 0) labels.unshift(`+${ev.pathBonus}`);
      if (ev.speed === 'fast') labels.push('FAST!!');
      else if (ev.speed === 'quick') labels.push('QUICK');
      labels.forEach((text) => {
        const lc = text === 'FAST!!' ? PALETTE.rose : text === 'QUICK' ? PALETTE.amber : text === 'LONG SHOT' || text === 'DIAGONAL SNIPE' ? PALETTE.purple : text === 'SCOPE' || text === 'HINTED' ? PALETTE.red : text.startsWith('×') ? PALETTE.white : PALETTE.green;
        pushFloat(text, { color: lc, size: 15 + (text === 'FAST!!' ? 3 : 0), dy: -42, life: 1.05 });
      });
      if (!ev.classic && ev.chain >= 5 && ev.chain % 5 === 0) {
        fx.floatText(mx, Math.min(innerHeight - 100, my + 30), `${ev.chain} CHAIN  ×${ev.mult.toFixed(1)}`, { color: PALETTE.white, size: 15, dy: -28, life: 1.25 });
      }
    }
    if (ev.goldHits > 0 && ci && cj) {
      pushFloat(`GOLD ×${ev.goldMult}${ev.goldCoins ? `  +${ev.goldCoins} コイン` : ''}`, { color: PALETTE.amber, size: 18, dy: -45, life: 1.4 });
      fx.ring(mx, my, PALETTE.amber, 85);
      fx.burst(mx, my, { color: PALETTE.amber, count: Math.round(24 * fxScale), power: 1.1, size: 3.5 });
      sound.goldHit();
    }
    if (ev.fuseHits > 0 && ci && cj) {
      pushFloat(`ターゲット達成！ +${fmt(ev.fusePoints)}`, { color: PALETTE.rose, size: 18, dy: -48, life: 1.45 });
      fx.ring(mx, my, PALETTE.rose, 100);
      sound.fuseHit();
    }
    if (ev.digitsCleared.length > 0 && ci && cj) {
      const target = ui.scoreCenter();
      ev.digitsCleared.forEach((d) => {
        pushFloat(`DIGIT CLEAR (${d})  +${ev.digitPoints / ev.digitsCleared.length}`, { color: PALETTE.purple, size: 18, dy: -48, life: 1.5 });
      });
      fx.ring(mx, my, PALETTE.purple, 90);
      fx.burst(mx, my, { color: PALETTE.purple, count: 30, power: 1.2, size: 3.5 });
      fx.flyText(mx, my - 40, target.x, target.y, `+${ev.digitPoints}`, { color: PALETTE.purple, size: 18, dur: 0.6, delay: 0.3 });
      sound.digitClear(ev.digitsCleared.length);
    }
    ui.markRemoving(ev.i, ev.j);
    sound.remove(ev.chain, ev.heat);
    vibrate(12 + Math.round(ev.heat * 20));
    fx.shake(ui.boardWrap, CONFIG.fx.shakeBase * (0.5 + ev.heat * 1.5 + speedBoost + feverBoost) * fxScale, 160);
    if (ev.fever && !game.classic && ev.clearedRows.length === 0 && ci && cj) {
      fx.freeze(60);
      await sleep(70);
      if (gen !== navGen) return;
      punch();
      for (const r of new Set([Math.floor(ev.i / WIDTH), Math.floor(ev.j / WIDTH)])) {
        const rr = ui.rowRect(r);
        if (rr) { fx.rowSweep(rr.y, rr.h, color); fx.rowSweep(rr.y, rr.h, PALETTE.white); }
      }
      fx.ring(mx, my, color, 150);
      fx.burst(mx, my, { color: PALETTE.white, count: Math.round(44 * fxScale), power: 1.5, size: 3.5 });
      fx.trail(ci.x, ci.y, cj.x, cj.y, PALETTE.white, 16);
      fx.shake(ui.boardWrap, 6, 260);
      fx.fireworks(1);
      sound.feverHit(feverTick);
      vibrate([20, 30, 40]);
    }
    if (ev.feverExtendMs > 0) {
      const fb = document.getElementById('hud-fever')?.getBoundingClientRect();
      if (fb) fx.floatText(fb.left + fb.width * 0.5, fb.top + fb.height + 8, `FEVER +${(ev.feverExtendMs / 1000).toFixed(1)}s`, { color: PALETTE.rose, size: 13 * (0.7 + 0.3 * fxScale), dy: 20, life: 0.9 });
      ui.renderHud(game);
    }

    if (ev.clearedRows.length > 0) {
      queuedTap = null;   // 行が縮約して座標が変わるため先行予約を破棄
      lineStreak += 1;
      const n = ev.clearedRows.length;
      const boost = Math.min(4, lineStreak - 1) + feverBoost;
      const streakColor = [PALETTE.amber, PALETTE.amber, PALETTE.rose, PALETTE.red, PALETTE.purple, PALETTE.purple][boost];
      fx.freeze(CONFIG.fx.hitStopMs + boost * 30);
      await sleep(CONFIG.fx.hitStopMs + boost * 40);
      if (gen !== navGen) return;
      ui.markRowsRemoving(ev.clearedRows);
      punch();
      for (const rIdx of ev.clearedRows) {
        const rr = ui.rowRect(rIdx);
        if (!rr) continue;
        fx.rowSweep(rr.y, rr.h, color);
        if (boost >= 1) fx.rowSweep(rr.y, rr.h, streakColor);
        for (let k = 0; k < WIDTH; k++) {
          const cc = ui.cellCenter(rIdx * WIDTH + k);
          if (!cc) continue;
          fx.burst(cc.x, cc.y, {
            color: k % 2 ? color : PALETTE.white,
            count: Math.round((CONFIG.fx.particlesPerRow / WIDTH) * (1 + boost * 0.45) * fxScale),
            power: 1.2 + ev.heat + boost * 0.3, size: 3.5 + boost * 0.4,
          });
        }
        if (boost >= 2) fx.ring(innerWidth / 2, rr.y + rr.h / 2, streakColor, 160 + boost * 40);
      }
      const firstRow = ui.rowRect(ev.clearedRows[0]);
      const y = Math.max(120, firstRow ? firstRow.y : innerHeight / 2);
      const target = ui.scoreCenter();
      fx.floatText(innerWidth / 2, y - 28, n > 1 ? `${n} LINES  +${ev.rowPoints}` : `LINE  +${ev.rowPoints}`, { color: PALETTE.amber, size: 22 + boost * 2.5, dy: -56, life: 1.3 });
      fx.flyText(innerWidth / 2, y - 28, target.x, target.y, `+${ev.rowPoints}`, { color: PALETTE.amber, size: 20, dur: 0.6, delay: 0.45 });
      if (lineStreak >= 2) {
        fx.floatText(innerWidth / 2, y - 58, `${lineStreak}連続 LINE!`, { color: streakColor, size: 22 + boost * 3, dy: -48, life: 1.45 });
      }
      if (lineStreak >= 4 || feverBoost) fx.fireworks(2 + boost);
      fx.flash(n > 1 || boost >= 1 ? `rgba(245,166,35,${0.22 + boost * 0.08})` : 'rgba(255,255,255,0.14)');
      fx.shake(ui.boardWrap, 6 + n * 3 + boost * 4, 320 + boost * 80);
      sound.rowClear(n, lineStreak - 1 + feverBoost);
      vibrate(boost >= 2 ? [40, 40, 80, 40, 120] : [30, 40, 60]);
      await sleep(220 + boost * 60);
      if (gen !== navGen) return;
    } else {
      lineStreak = 0;
      await sleep(180);
      if (gen !== navGen) return;
    }
    redraw();
    setTimeout(() => ui.bumpScore(), 250);
    busy = false;
    flushQueuedTap();
  }

  function flushQueuedTap() {
    if (queuedTap === null) return;
    const pos = queuedTap;
    queuedTap = null;
    if (busy || overlayOpen() || slotActive || !game.stage || game.stage.status !== 'play') return;
    if (game.stage.board[pos] > 0) handle(game.tap(pos, Date.now()));
  }

  async function onSkillLine(ev) {
    const gen = navGen;
    busy = true;
    queuedTap = null;
    document.body.classList.remove('skill');
    lineStreak = 0;
    const r = ui.rowRect(ev.row);
    fx.freeze(CONFIG.fx.hitStopMs + 60);
    await sleep(CONFIG.fx.hitStopMs + 80);
    if (gen !== navGen) return;
    ui.markRowsRemoving([ev.row]);
    punch();
    if (r) {
      fx.rowSweep(r.y, r.h, PALETTE.rose); fx.rowSweep(r.y, r.h, PALETTE.white);
      for (let k = 0; k < WIDTH; k++) {
        const cc = ui.cellCenter(ev.row * WIDTH + k);
        if (!cc) continue;
        fx.burst(cc.x, cc.y, { color: k % 2 ? PALETTE.rose : PALETTE.white, count: Math.round(14 * fxScale), power: 1.6, size: 4 });
      }
      fx.ring(innerWidth / 2, r.y + r.h / 2, PALETTE.rose, 200);
      const target = ui.scoreCenter();
      fx.floatText(innerWidth / 2, Math.max(120, r.y - 30), `LINE BREAK  +${fmt(ev.points)}`, { color: PALETTE.rose, size: 24, dy: -56, life: 1.4 });
      fx.flyText(innerWidth / 2, Math.max(120, r.y - 30), target.x, target.y, `+${fmt(ev.points)}`, { color: PALETTE.rose, size: 20, dur: 0.6, delay: 0.45 });
    }
    fx.flash('rgba(240,98,146,0.25)');
    fx.shake(ui.boardWrap, 10, 400);
    sound.rowClear(1, 3);
    vibrate([40, 40, 80, 40, 120]);
    ui.toast(`LINE BREAK −${fmt(ev.price)} コイン（残り ${fmt(ev.coins)}）`, 2000);
    await sleep(300);
    if (gen !== navGen) return;
    redraw();
    setTimeout(() => ui.bumpScore(), 250);
    busy = false;
  }

  async function onStageClear(ev) {
    const gen = navGen;
    busy = true;
    if (!ev._replay) {
      await sleep(200);
      if (gen !== navGen) return;
      sound.stageClear();
      fx.fireworks(ev.perfect ? 9 : 6);
      punch();
      if (ev.perfect) { sound.perfect(0.6); fx.flash('rgba(62,207,142,0.2)'); }
      vibrate([40, 60, 40, 60, 120]);
      const cx = innerWidth / 2, cy = innerHeight * 0.38;
      fx.floatText(cx, cy, 'ALL CLEAR', { color: PALETTE.amber, size: 40, dy: -28, life: 2.0 });
      if (ev.addClearMult > 1) {
        const tag = ev.addsUsed === 0 ? `ノー ADD ボーナス ×${ev.addClearMult}` : `少 ADD ボーナス ×${ev.addClearMult}`;
        fx.floatText(cx, cy + 40, `${tag}  +${fmt(ev.addClearBonus)}`, { color: PALETTE.green, size: 17, dy: -26, life: 2.0 });
      }
      fx.floatText(cx, cy + 70, `BONUS +${fmt(ev.clearBonus + ev.perfectBonus + ev.savedBonus + ev.hintBonus)}${ev.perfect ? '  PERFECT' : ''}`, { color: PALETTE.white, size: 16, dy: -24, life: 2.0 });
      if (ev.chain > 0 && !ev.classic) fx.floatText(cx, cy + 98, `チェーン ×${ev.mult.toFixed(1)} を引き継ぎ`, { color: heatColor(game.heat), size: 14, dy: -22, life: 2.0 });
      if (ev.questBonus) fx.floatText(cx, cy + 122, `クエスト達成 +${fmt(ev.questBonus)}`, { color: PALETTE.green, size: 15, dy: -22, life: 2.0 });
      if (ev.lifeGain) { ui.renderLives(game.run.lives, game.cfg.lives.max, { gained: true }); sound.lifeGain(); }
      ui.renderHud(game);
      if (CONFIG.flow.continueAfterClear && !ev.worldEnd && !ev.isLast) {
        await sleep(CONFIG.flow.autoNextMs);
        if (gen !== navGen) return;
        busy = false;
        handle(game.nextStage(Date.now()));
        return;
      }
      await sleep(900);
      if (gen !== navGen) return;
    }
    const coinMultLabel = (ev.hard || ev.rogue) && ev.coinMult && ev.coinMult !== 1 ? ` (×${ev.coinMult})` : '';
    const gambitNames = (ev.gambits?.length ? ev.gambits : ev.gambit ? [ev.gambit] : []).map((g) => g.name).join(' + ');
    const addMultLabel = ev.addsUsed === 0 ? `ノー ADD ボーナス (×${ev.addClearMult})` : `少 ADD ボーナス (×${ev.addClearMult})`;
    const card = ui.showOverlay(`
      <div class="eyebrow">${ev.isLast ? 'final stage' : `world ${game.worldOf(game.run.stageIndex) + 1} clear`} · stage ${pad2(ev.stage)}</div>
      <h1>${ev.perfect ? 'Perfect!' : 'World Clear'}</h1>
      <div class="ja">${ev.isLast ? '全ステージをクリアしました！' : `ワールド ${game.worldOf(game.run.stageIndex) + 1} の 5 ステージをクリアしました。`}</div>
      <div class="result">
        <div class="rank ${ev.rank}" id="ov-rank">${ev.rank}</div>
        <div class="stars"><span class="star">★</span><span class="star">★</span><span class="star">★</span></div>
      </div>
      <div class="rows">
        <div class="row"><span class="k">プレイスコア</span><span class="v">${fmt(ev.playScore)}</span></div>
        ${ev.addClearBonus ? `<div class="row"><span class="k">${addMultLabel}</span><span class="v plus">+${fmt(ev.addClearBonus)}</span></div>` : ''}
        <div class="row"><span class="k">クリアボーナス</span><span class="v plus">+${fmt(ev.clearBonus)}</span></div>
        ${ev.perfect ? `<div class="row"><span class="k">パーフェクトボーナス</span><span class="v plus">+${fmt(ev.perfectBonus)}</span></div>` : ''}
        ${ev.savedBonus ? `<div class="row"><span class="k">残り ADD ボーナス（${ev.addsSaved}回）</span><span class="v plus">+${fmt(ev.savedBonus)}</span></div>` : ''}
        ${ev.hintBonus ? `<div class="row"><span class="k">残りヒントボーナス（${ev.hintsSaved}回）</span><span class="v plus">+${fmt(ev.hintBonus)}</span></div>` : ''}
        ${ev.quest ? `<div class="row"><span class="k">クエスト「${ev.quest.text}」</span><span class="v${ev.questBonus ? ' plus' : ''}">${ev.questBonus ? `+${fmt(ev.questBonus)}` : '未達成'}</span></div>` : ''}
        ${ev.lifeGain ? `<div class="row"><span class="k">ライフ回復</span><span class="v plus">+${ev.lifeGain} ♥</span></div>` : ''}
        ${ev.worldEnd && !ev.isLast && ev.classic && ev.investAdds ? `<div class="row"><span class="k">次ワールド引き継ぎ</span><span class="v plus">各面 ADD +${ev.investAdds}</span></div>` : ''}
        ${ev.worldEnd && !ev.isLast && !ev.classic && (ev.investChain || ev.investHearts) ? `<div class="row"><span class="k">次ワールド引き継ぎ</span><span class="v plus">開始チェーン +${ev.investChain}${ev.investHearts ? ` · ♥+${ev.investHearts}` : ''}</span></div>` : ''}
        <div class="row"><span class="k">ステージ最高スコア${ev.coinUsed ? '（記録対象外）' : ''}</span><span class="v${ev.stageBestUpdated ? ' plus' : ''}">${fmt(ev.stageBest)}${ev.stageBestUpdated && ev.prevBest ? ' NEW!' : ''}</span></div>
        <div class="row"><span class="k">獲得コイン${coinMultLabel}</span><span class="v plus">+${fmt(ev.coinsGained)} → ${fmt(ev.coins)}</span></div>
        ${gambitNames ? `<div class="row"><span class="k">GAMBIT</span><span class="v">${gambitNames}</span></div>` : ''}
        <div class="row"><span class="k">ワールドランク</span><span class="v">${rankSummaryWorld(game.worldOf(game.run.stageIndex))}</span></div>
        ${ev.classic ? '' : `<div class="row"><span class="k">最高倍率（今回 / 通算）</span><span class="v">×${ev.maxMult.toFixed(1)} / ×${ev.runMaxMult.toFixed(1)}</span></div>`}
        <div class="row total"><span class="k">合計スコア</span><span class="v">${fmt(ev.score)}</span></div>
      </div>
      <div class="actions">
        <button class="btn btn-primary" id="ov-next">${ev.isLast ? '結果を見る' : '次のワールドへ →'}</button>
        <button class="btn btn-ghost" id="ov-review">感想戦（手の評価）</button>
        <button class="btn btn-ghost" id="ov-title">タイトルへ戻る</button>
      </div>`);
    card.querySelector('#ov-review').onclick = () => showReview(() => onStageClear({ ...ev, _replay: true }));
    if (ev._replay) {
      card.querySelectorAll('.star').forEach((s, k) => { s.classList.add('show'); if (k < ev.stars) s.classList.add('on'); });
      card.querySelector('#ov-rank')?.classList.add('show');
    } else {
      ui.animateStars(card, ev.stars);
      setTimeout(() => {
        if (gen !== navGen) return;
        card.querySelector('#ov-rank')?.classList.add('show');
        if (ev.rank === 'S') {
          if (!ev.perfect) sound.perfect(0);
          fx.fireworks(4);
        }
      }, 1050);
    }
    card.querySelector('#ov-next').onclick = () => { busy = false; handle(game.nextStage(Date.now())); };
    card.querySelector('#ov-title').onclick = () => { busy = false; showTitle(); };
  }

  // ---------- 感想戦 ----------
  function showReview(back, pick = null) {
    const reviews = game.run?.reviews ?? [];
    if (!reviews.length) { ui.toast('記録がありません'); return; }
    const idx = pick ?? reviews.length - 1;
    const rev = reviews[idx];
    const revCfg = (rev.hard || rev.gambits?.length)
      ? composeConfig(CONFIG, rev.gambits ?? [], { hard: !!rev.hard })
      : game.cfg;
    const a = analyzeStage(revCfg, rev.history, { classic: game.classic });
    const mark = { best: '★', good: '○', missed: '△', blunder: '✖', note: '・' };
    const rowsHtml = a.moves.map((m, k) => {
      const head = m.type === 'remove' ? `${m.board[m.i]} と ${m.board[m.j]}  +${m.points}${game.classic ? '' : `  ×${m.mult.toFixed(1)}`}` : m.type === 'add' ? 'ADD' : 'ヒント';
      return `<button type="button" class="rv-row rv-${m.verdict}" data-k="${k}"><span class="rv-mark">${mark[m.verdict]}</span><span class="rv-head">${k + 1}. ${head}</span><span class="rv-text">${m.text}</span></button>`;
    }).join('');
    const tabs = reviews.map((r, k) => {
      const lbl = dailyRun.active ? 'DAILY' : `S${pad2(r.stage)}`;
      return `<button class="btn btn-ghost rv-tab ${k === idx ? 'on' : ''}" data-idx="${k}">${lbl}${r.cleared ? '' : ' ✖'}</button>`;
    }).join('');
    const card = ui.showOverlay(`
      <div class="eyebrow">review · ${dailyRun.active ? dailyRun.dateKey : `stage ${pad2(rev.stage)}`}</div>
      <h1>感想戦</h1>
      <div class="ja">★ 最善手　○ 良手　△ より高得点の手あり　✖ 悪手（手詰まり化・チェーン切れ）</div>
      <div class="rv-tabs">${tabs}</div>
      <div class="rows">
        <div class="row"><span class="k">手数 / 最善手</span><span class="v">${a.summary.removes} / ${a.summary.bestCount}</span></div>
        <div class="row"><span class="k">悪手 / 逃したスコア</span><span class="v">${a.summary.blunders} / ${fmt(a.summary.missed)}</span></div>
        <div class="row"><span class="k">${game.classic ? '行消し / 数字全消し' : '最高倍率 / 行消し / 数字全消し'}</span><span class="v">${game.classic ? `${a.summary.rowsCleared} / ${a.summary.digitClears}` : `×${a.summary.maxMult.toFixed(1)} / ${a.summary.rowsCleared} / ${a.summary.digitClears}`}</span></div>
      </div>
      <div class="rv-board" id="rv-board"></div>
      <div class="rv-list">${rowsHtml || '<div class="ja">手の記録がありません。</div>'}</div>
      <div class="actions"><button class="btn btn-primary" id="ov-back">戻る</button></div>`);
    const boardBox = card.querySelector('#rv-board');
    const showMove = (k) => {
      const m = a.moves[k];
      card.querySelectorAll('.rv-row').forEach((r) => r.classList.toggle('on', Number(r.dataset.k) === k));
      const cells = m.board.map((c, p) => {
        let cls = 'rv-cell' + (c === 0 ? ' empty' : '');
        if (m.type === 'remove' && (p === m.i || p === m.j)) cls += ' mine';
        if (m.best && (p === m.best.i || p === m.best.j)) cls += ' best';
        return `<span class="${cls}">${c || ''}</span>`;
      }).join('');
      boardBox.innerHTML = `<div class="rv-grid">${cells}</div><div class="rv-legend">${m.type === 'remove' ? '<span class="mine">■</span> 選んだ手' : ''}${m.best ? '　<span class="best">■</span> 最善手 (+' + m.best.points + ')' : ''}</div>`;
    };
    card.querySelectorAll('.rv-row').forEach((r) => r.addEventListener('click', () => showMove(Number(r.dataset.k))));
    card.querySelectorAll('.rv-tab').forEach((b) => b.addEventListener('click', () => showReview(back, Number(b.dataset.idx))));
    const firstBad = a.moves.findIndex((m) => m.verdict === 'blunder' || m.verdict === 'missed');
    if (a.moves.length) showMove(firstBad >= 0 ? firstBad : 0);
    card.querySelector('#ov-back').onclick = back;
  }

  function rankSummaryWorld(w) {
    const first = w * CONFIG.worldSize;
    return `<span class="ranks">${stages.slice(first, first + CONFIG.worldSize).map((s) => { const r = game.progress.ranks[s.stage] ?? '·'; return `<span class="${r}">${r}</span>`; }).join('')}</span>`;
  }

  async function onStageFailed(ev) {
    const gen = navGen;
    busy = true;
    const maxLives = game.cfg.lives.max;
    if (!ev._replay) {
      if (ev.reason === 'giveUp') sound.giveUp(); else sound.fail();
      vibrate([80, 50, 80]);
      if (!ev.classic) ui.renderLives(ev.lives + 1, maxLives, { lost: true });
      fx.flash('rgba(239,68,68,0.18)');
      fx.shake(ui.boardWrap, 8, 400);
      await sleep(850);
      if (gen !== navGen) return;
    }
    const title = ev.reason === 'giveUp' ? 'ギブアップ' : '手詰まり';
    const text = ev.reason === 'giveUp'
      ? 'ステージをギブアップしました。獲得スコアの半分は残ります。'
      : ev.reason === 'blindHint'
        ? '消せるペアも追加回数もない状態でヒントを押してしまいました。'
        : '消せるペアがなく、追加回数も残っていません。';
    const card = ui.showOverlay(`
      <div class="eyebrow">stage ${pad2(ev.stage)}</div>
      <h1>${title}</h1>
      <div class="ja">${text}${ev.classic ? ' 新しい盤面でやり直せます。' : ' ライフを 1 つ失いました。'}</div>
      <div class="rows">
        <div class="row"><span class="k">失ったスコア</span><span class="v minus">−${fmt(ev.lost)}</span></div>
        ${ev.kept ? `<div class="row"><span class="k">残ったスコア</span><span class="v plus">${fmt(ev.kept)}</span></div>` : ''}
        ${ev.classic ? '' : `<div class="row"><span class="k">残りライフ</span><span class="v">${'♥'.repeat(Math.max(0, ev.lives))}${'♡'.repeat(Math.max(0, maxLives - ev.lives))}</span></div>`}
        ${ev.classic ? '' : `<div class="row"><span class="k">最高倍率</span><span class="v">×${ev.maxMult.toFixed(1)}</span></div>`}
        <div class="row total"><span class="k">合計スコア</span><span class="v">${fmt(game.run.score)}</span></div>
      </div>
      <div class="actions">
        <button class="btn btn-warn" id="ov-retry">新しい盤面でリトライ</button>
        <button class="btn btn-ghost" id="ov-review">感想戦（どこで詰んだか）</button>
        <button class="btn btn-ghost" id="ov-title">タイトルへ戻る</button>
      </div>`);
    card.querySelector('#ov-review').onclick = () => showReview(() => onStageFailed({ ...ev, _replay: true }));
    card.querySelector('#ov-retry').onclick = () => { busy = false; handle(game.retryStage()); };
    card.querySelector('#ov-title').onclick = () => { busy = false; showTitle(); };
  }

  async function onRunOver(ev) {
    const gen = navGen;
    busy = true;
    sound.runOver(); vibrate([120, 80, 200]);
    ui.renderLives(1, game.cfg.lives.max, { lost: true });
    fx.flash('rgba(239,68,68,0.25)');
    fx.shake(ui.boardWrap, 10, 500);
    await sleep(1000);
    if (gen !== navGen) return;
    const w = game.worldOf(ev.resumeStage) + 1;
    const card = ui.showOverlay(`
      <div class="eyebrow">game over</div>
      <h1 class="big">${fmt(ev.score)}</h1>
      <div class="ja">ライフが尽きました。${ev.score >= ev.best && ev.score > 0 ? 'ベストスコアを更新しました！' : `ベストスコア: ${fmt(ev.best)}`}</div>
      <div class="rows">
        <div class="row"><span class="k">到達ステージ</span><span class="v">STAGE ${pad2(ev.stage)}</span></div>
        <div class="row"><span class="k">最高倍率</span><span class="v">×${ev.runMaxMult.toFixed(1)}</span></div>
        <div class="row"><span class="k">再開地点</span><span class="v">WORLD ${w} (STAGE ${pad2(ev.resumeStage + 1)})</span></div>
      </div>
      <div class="actions">
        <button class="btn btn-primary" id="ov-restart">ワールド ${w} の最初から挑戦</button>
        <button class="btn btn-ghost" id="ov-title">タイトルへ戻る</button>
      </div>`);
    card.querySelector('#ov-restart').onclick = () => { busy = false; handle(game.restartFromWorld()); };
    card.querySelector('#ov-title').onclick = () => { busy = false; game.abandonRun(); showTitle(); };
  }

  function showComplete(ev) {
    fx.fireworks(12);
    sound.stageClear();
    const card = ui.showOverlay(`
      <div class="eyebrow">all ${stages.length} stages</div>
      <h1 class="big">Complete</h1>
      <div class="ja">全ステージをクリアしました！ 合計 ${fmt(ev.score)} 点（ベスト ${fmt(ev.best)} 点）</div>
      <div class="rows">
        <div class="row"><span class="k">集めたスター</span><span class="v">★ ${game.totalStars} / ${stages.length * 3}</span></div>
        <div class="row"><span class="k">ランク内訳</span><span class="v">${rankSummary()}</span></div>
      </div>
      <div class="actions">
        <button class="btn btn-primary" id="ov-title">タイトルへ戻る</button>
      </div>`);
    card.querySelector('#ov-title').onclick = () => { game.abandonRun(); showTitle(); };
  }

  function rankSummary() {
    const c = game.rankCounts;
    return `<span class="ranks"><span class="S">S ×${c.S}</span><span class="A">A ×${c.A}</span><span class="B">B ×${c.B}</span><span class="C">C ×${c.C}</span></span>`;
  }

  // ---------- Title・Menu ----------
  const dailyRun = { active: false, dateKey: '', def: null };
  function leaveDaily() {
    if (!dailyRun.active) return;
    dailyRun.active = false;
    game = mainGame;
    applyMode();
    if (game.run && game.stage && game.stage.status === 'play') redraw();
  }

  function showTitle() {
    navGen += 1;
    busy = false; queuedTap = null; titleShown = true;
    bgm.stop(0.3);
    if (slotActive) leaveSlot();
    try { localStorage.setItem('numbermatch.tab', titleTab); } catch { /* 無視 */ }
    if (vs.active) leaveVs();
    if (dailyRun.active) leaveDaily();
    if (titleTab === 'slot') { showSlotTitle(); return; }
    if (titleTab === 'vs') { showVsTitle(); return; }
    if (titleTab === 'daily') { showDailyTitle(); return; }
    const canResume = game.run && game.stage && (game.stage.status === 'play' || game.stage.status === 'clear' || game.stage.status === 'failed');
    const daily = game.dailyStatus(Date.now());
    const worlds = [];
    const total = Math.ceil(stages.length / CONFIG.worldSize);
    const extraFrom = game.worldOf(Math.max(0, stages.findIndex((s) => s.extra)));
    for (let w = 0; w < total; w++) {
      const unlocked = w < game.unlockedWorlds;
      const first = w * CONFIG.worldSize;
      const inWorld = stages.slice(first, first + CONFIG.worldSize);
      const starsIn = inWorld.reduce((a, s) => a + (game.progress.stars[s.stage] ?? 0), 0);
      const ranksIn = inWorld.map((s) => game.progress.ranks[s.stage] ?? '·').join(' ');
      const extra = inWorld[0]?.extra;
      worlds.push(`<button class="btn btn-ghost ${extra ? 'extra' : ''}" data-world="${w}" ${unlocked ? '' : 'disabled'}>${extra ? `EXTRA ${w + 1 - extraFrom}` : `WORLD ${w + 1}`}<small>${unlocked ? `★ ${starsIn}/${CONFIG.worldSize * 3}` : '未解放'}</small>${unlocked ? `<small>${ranksIn}</small>` : ''}</button>`);
    }
    const modeDesc = game.classic
      ? 'じっくり遊べる基本ルールです。チェーン倍率や制限時間はなく、ADD なしでクリアするとスコアが 3 倍になります。'
      : game.hard
        ? `高難易度モードです。ADD ${CONFIG.hard.addsPerStage}回・ライフ ${CONFIG.hard.rules.lives.max}・ヒント ${CONFIG.hard.rules.hint.perStage}回の代わりにスコア ×${CONFIG.hard.pointMult}・コイン ×${CONFIG.hard.coinMult}。ワールド開始時にカードを選びます。`
        : game.rogue
          ? `ワールドごとにカードが最大 ${CONFIG.rogue.maxGambits} 枚まで積み上がるモードです。効果を組み合わせてコイン ×${CONFIG.rogue.coinMult} を目指せます。`
          : 'チェーン倍率と FEVER でハイスコアを狙う標準モードです。ADD なしでクリアするとスコア 3 倍のボーナスが入ります。';
    const card = ui.showOverlay(`
      <div class="eyebrow">number match</div>
      <h1 class="big">THE TEN</h1>
      <div class="ja">同じ数字か、足して 10 になるペアをタップして全部消すパズルです。</div>
      ${modeTabs()}
      <div class="ja mode-desc">${modeDesc}</div>
      <div class="rows">
        <div class="row"><span class="k">所持コイン</span><span class="v">${fmt(game.coins)}</span></div>
        <div class="row"><span class="k">ベストスコア</span><span class="v">${fmt(game.progress.bestScore)}</span></div>
        <div class="row"><span class="k">獲得スター</span><span class="v">★ ${game.totalStars} / ${stages.length * 3}</span></div>
        <div class="row"><span class="k">ランク</span><span class="v">${rankSummary()}</span></div>
      </div>
      <div class="actions">
        ${daily.available ? `<button class="btn btn-primary daily" id="ov-daily">デイリーボーナス Day ${daily.day}（+${fmt(daily.reward)} コイン）</button>` : `<div class="meta">デイリーボーナス Day ${daily.day} 受取済み（次は朝 ${CONFIG.daily.resetHour} 時以降）</div>`}
        ${canResume ? `<button class="btn btn-primary" id="ov-resume">続きから（STAGE ${pad2(game.stageDef.stage)}）</button>` : ''}
        <button class="btn ${canResume ? 'btn-ghost' : 'btn-primary'}" id="ov-new">最初から遊ぶ</button>
        <div class="worlds">${worlds.join('')}</div>
        <button class="btn btn-ghost" id="ov-customize">カスタマイズ（テーマ・効果音）</button>
        <button class="btn btn-ghost" id="ov-records">ステージ記録一覧</button>
        <button class="btn btn-ghost" id="ov-rules">遊び方</button>
      </div>`);
    card.querySelector('#ov-customize').onclick = () => showCustomize(showTitle);
    card.querySelector('#ov-records').onclick = showRecords;
    card.querySelector('#ov-daily')?.addEventListener('click', () => {
      ensureAudio();
      const ev = game.claimDaily(Date.now());
      if (!ev) { showTitle(); return; }
      sound.coin?.(); fx.fireworks(ev.day >= ev.days ? 6 : 3); punch();
      fx.floatText(innerWidth / 2, innerHeight * 0.4, `+${fmt(ev.reward)} コイン`, { color: PALETTE.amber, size: 36, dy: -30, life: 1.8 });
      ui.toast(`デイリーボーナス Day ${ev.day}: +${fmt(ev.reward)} コイン（連続 ${ev.streak} 日）`, 3000);
      showTitle();
    });
    bindTabs(card);
    card.querySelector('#ov-resume')?.addEventListener('click', () => {
      ensureAudio();
      titleShown = false;
      bgm.setSong(bgm.songFor(game.run.stageIndex));
      const st = game.stage;
      if (st.status === 'clear') { ui.hideOverlay(); redraw(); handle(game.nextStage()); return; }
      if (st.status === 'failed') { handle(game.retryStage()); return; }
      game.resume(Date.now());
      ui.hideOverlay(); redraw();
      if (game.pendingGambit) showGambit(game.pendingGambit, game.gambitList);
    });
    const startNew = (idx) => {
      const go = () => { ensureAudio(); titleShown = false; handle(game.newRun(idx)); };
      if (canResume) {
        confirmAction({
          eyebrow: 'new game',
          title: '最初から始めますか？',
          message: `進行中の STAGE ${pad2(game.stageDef.stage)} のデータは上書きされます。`,
          okLabel: '新しく始める',
          okClass: 'btn-primary',
          onOk: go,
          onCancel: showTitle,
        });
      } else {
        go();
      }
    };
    card.querySelector('#ov-new').onclick = () => startNew(0);
    card.querySelectorAll('[data-world]').forEach((b) => b.addEventListener('click', () => {
      startNew(Number(b.dataset.world) * CONFIG.worldSize);
    }));
    card.querySelector('#ov-rules').onclick = showRules;
  }

  function showGambit(options, owned = []) {
    const ownedHtml = owned.length
      ? `<div class="gambit-owned">${owned.map((g) => `<span class="gambit-pill">${g.name}</span>`).join('')}</div>`
      : '';
    const desc = game.rogue
      ? `所持カードに 1 枚追加します（最大 ${CONFIG.rogue.maxGambits} 枚）。効果の組み合わせを狙いましょう。`
      : `このワールドの ${CONFIG.worldSize} ステージで有効になるカードを 1 枚選びます。メリットとデメリットがセットです。`;
    const card = ui.showOverlay(`
      <div class="eyebrow">${game.rogue ? 'rogue' : 'hard'} · world ${game.worldOf(game.run.stageIndex) + 1}</div>
      <h1>GAMBIT</h1>
      <div class="ja">${desc}</div>
      ${ownedHtml}
      <div class="gambits">${options.map((g) => `<button class="btn btn-ghost gambit" data-gambit="${g.id}"><b>${g.name}</b><span class="up">＋ ${g.up}</span><span class="down">－ ${g.down}</span></button>`).join('')}</div>`);
    card.querySelectorAll('[data-gambit]').forEach((b) => b.addEventListener('click', () => {
      ensureAudio(); sound.select?.(); punch();
      const evs = game.chooseGambit(b.dataset.gambit, Date.now());
      ui.hideOverlay(); redraw();
      handle(evs);
    }));
  }

  function modeTabs() {
    const on = (t) => (titleTab === t ? 'on' : '');
    return `<div class="mode-tabs" role="tablist">
        <button class="mode-tab ${on('normal')}" data-tab="normal" role="tab">NORMAL</button>
        <button class="mode-tab ${on('classic')}" data-tab="classic" role="tab">CLASSIC</button>
        <button class="mode-tab ${on('hard')} ${game.hardUnlocked ? '' : 'locked'}" data-tab="hard" role="tab">HARD</button>
        <button class="mode-tab ${on('rogue')}" data-tab="rogue" role="tab">ROGUE</button>
        <button class="mode-tab ${on('daily')}" data-tab="daily" role="tab">DAILY</button>
        <button class="mode-tab ${on('slot')}" data-tab="slot" role="tab">SLOT</button>
        <button class="mode-tab ${on('vs')}" data-tab="vs" role="tab">VS</button>
      </div>`;
  }
  function bindTabs(card) {
    card.querySelectorAll('.mode-tab').forEach((b) => b.addEventListener('click', () => {
      const t = b.dataset.tab;
      if (t === titleTab) return;
      if (t === 'hard' && !game.hardUnlocked) { ui.toast(`HARD は NORMAL のワールド ${CONFIG.hard.unlockStage / CONFIG.worldSize} クリアで解放されます`, 2600); return; }
      titleTab = t;
      if (t !== 'slot' && t !== 'vs' && t !== 'daily') { game.setMode(t); applyMode(); }
      showTitle();
    }));
  }

  // ---------- DAILY CHALLENGE ----------
  function showDailyTitle() {
    const dateKey = mainGame.dailyKey(Date.now());
    const def = makeDailyStage(dateKey);
    const rec = mainGame.dailyChallenge?.[dateKey] ?? null;
    const card = ui.showOverlay(`
      <div class="eyebrow">daily challenge · ${dateKey}</div>
      <h1 class="big">THE TEN</h1>
      ${modeTabs()}
      <div class="ja mode-desc">毎日更新される共通の盤面です。家族や友だちとスコアを比べてみましょう（朝 ${CONFIG.daily.resetHour} 時更新）。</div>
      <div class="rows">
        <div class="row"><span class="k">今日の盤面</span><span class="v">${def.cellsCount} マス · ADD ${def.adds}回</span></div>
        <div class="row"><span class="k">今日のベストスコア</span><span class="v">${rec ? fmt(rec.bestScore) : '未挑戦'}</span></div>
        <div class="row"><span class="k">ランク / スター</span><span class="v">${rec ? `${rec.rank} · ${'★'.repeat(rec.stars)}${'☆'.repeat(3 - rec.stars)}` : '·'}</span></div>
        <div class="row"><span class="k">挑戦回数</span><span class="v">${rec ? `${rec.plays} 回` : '0 回'}</span></div>
      </div>
      <div class="actions">
        <button class="btn btn-primary" id="ov-daily-play">${rec ? 'もう一度挑戦する' : '今日の盤面に挑戦'}</button>
        ${rec ? '<button class="btn btn-ghost" id="ov-daily-copy">今日の結果をコピー</button>' : ''}
        <button class="btn btn-ghost" id="ov-rules">遊び方</button>
      </div>`);
    bindTabs(card);
    card.querySelector('#ov-daily-play').onclick = () => { ensureAudio(); startDailyChallenge(dateKey, def); };
    card.querySelector('#ov-daily-copy')?.addEventListener('click', () => {
      copyShareText(formatDailyShare({ dateKey, score: rec.bestScore, rank: rec.rank, stars: rec.stars, moves: rec.moves, maxMult: rec.maxMult, perfect: rec.perfect }));
    });
    card.querySelector('#ov-rules').onclick = showRules;
  }

  function startDailyChallenge(dateKey, def) {
    titleShown = false;
    dailyRun.active = true;
    dailyRun.dateKey = dateKey;
    dailyRun.def = def;
    const dg = new Game([def], { ...CONFIG, dailyChallenge: true, flow: { ...CONFIG.flow, continueAfterClear: false } }, null);
    dg.coins = mainGame.coins;
    game = dg;
    applyMode();
    handle(game.newRun(0));
  }

  async function onDailyClear(ev) {
    const gen = navGen;
    busy = true; queuedTap = null;
    const moves = game.stage.history.filter((h) => h.type === 'remove').length;
    if (!ev._replay) {
      await sleep(200);
      if (gen !== navGen) return;
      sound.stageClear();
      fx.fireworks(ev.perfect ? 9 : 6);
      punch();
      if (ev.perfect) { sound.perfect(0.6); fx.flash('rgba(62,207,142,0.2)'); }
      vibrate([40, 60, 40, 60, 120]);
      await sleep(900);
      if (gen !== navGen) return;
      const { improved } = mainGame.recordDailyResult(dailyRun.dateKey, {
        score: ev.stageScore, rank: ev.rank, stars: ev.stars, moves, maxMult: ev.maxMult, perfect: ev.perfect,
      });
      mainGame.addCoins(ev.coinsGained);
      ev._improved = improved;
    }
    const shareText = formatDailyShare({
      dateKey: dailyRun.dateKey, score: ev.stageScore, rank: ev.rank, stars: ev.stars, moves, maxMult: ev.maxMult, perfect: ev.perfect,
    });
    const card = ui.showOverlay(`
      <div class="eyebrow">daily clear · ${dailyRun.dateKey}</div>
      <h1>${ev.perfect ? 'Perfect!' : 'Daily Clear'}</h1>
      <div class="ja">${ev._improved ? '今日のベストスコアを更新しました！' : '今日の盤面をクリアしました。'}</div>
      <div class="result">
        <div class="rank ${ev.rank} show">${ev.rank}</div>
        <div class="stars">${[0, 1, 2].map((k) => `<span class="star show${k < ev.stars ? ' on' : ''}">★</span>`).join('')}</div>
      </div>
      <div class="rows">
        <div class="row"><span class="k">スコア</span><span class="v">${fmt(ev.stageScore)}</span></div>
        ${ev.addClearBonus ? `<div class="row"><span class="k">${ev.addsUsed === 0 ? 'ノー ADD ボーナス' : '少 ADD ボーナス'} (×${ev.addClearMult})</span><span class="v plus">+${fmt(ev.addClearBonus)}</span></div>` : ''}
        <div class="row"><span class="k">手数 / 最高倍率</span><span class="v">${moves} 手 / ×${ev.maxMult.toFixed(1)}</span></div>
        <div class="row"><span class="k">獲得コイン</span><span class="v plus">+${fmt(ev.coinsGained)} → ${fmt(mainGame.coins)}</span></div>
      </div>
      <div class="actions">
        <button class="btn btn-primary" id="ov-daily-copy">結果をコピーして共有</button>
        <button class="btn btn-ghost" id="ov-daily-again">もう一度挑戦する</button>
        <button class="btn btn-ghost" id="ov-review">感想戦（手の評価）</button>
        <button class="btn btn-ghost" id="ov-title">タイトルへ戻る</button>
      </div>`);
    card.querySelector('#ov-daily-copy').onclick = () => copyShareText(shareText);
    card.querySelector('#ov-daily-again').onclick = () => { busy = false; startDailyChallenge(dailyRun.dateKey, dailyRun.def); };
    card.querySelector('#ov-review').onclick = () => showReview(() => onDailyClear({ ...ev, _replay: true }));
    card.querySelector('#ov-title').onclick = () => { busy = false; titleTab = 'daily'; showTitle(); };
  }

  async function onDailyFailed(ev) {
    const gen = navGen;
    busy = true; queuedTap = null;
    if (!ev._replay) {
      sound.fail(); vibrate([80, 50, 80]);
      fx.flash('rgba(239,68,68,0.18)');
      fx.shake(ui.boardWrap, 8, 400);
      await sleep(800);
      if (gen !== navGen) return;
    }
    const card = ui.showOverlay(`
      <div class="eyebrow">daily · ${dailyRun.dateKey}</div>
      <h1>手詰まり</h1>
      <div class="ja">今日の盤面で手詰まりになりました。何度でもやり直せます。</div>
      <div class="actions">
        <button class="btn btn-primary" id="ov-daily-again">最初からやり直す</button>
        <button class="btn btn-ghost" id="ov-review">感想戦（どこで詰んだか）</button>
        <button class="btn btn-ghost" id="ov-title">タイトルへ戻る</button>
      </div>`);
    card.querySelector('#ov-daily-again').onclick = () => { busy = false; startDailyChallenge(dailyRun.dateKey, dailyRun.def); };
    card.querySelector('#ov-review').onclick = () => showReview(() => onDailyFailed({ ...ev, _replay: true }));
    card.querySelector('#ov-title').onclick = () => { busy = false; titleTab = 'daily'; showTitle(); };
  }

  function copyShareText(text) {
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(() => ui.toast('結果をクリップボードにコピーしました', 2200)).catch(() => ui.toast(text, 4000));
    } else {
      ui.toast(text, 4000);
    }
  }

  // ---------- CUSTOMIZE ----------
  function showCustomize(back) {
    const u = mainGame.unlocks;
    const renderItems = (kind, cur) => CONFIG.customize[kind].map((item) => {
      const owned = u[kind].includes(item.id);
      const eq = cur === item.id;
      const tag = eq ? '使用中' : owned ? '所持済み' : `${fmt(item.price)} コイン`;
      const dis = !owned && mainGame.coins < item.price ? 'disabled' : '';
      return `<button class="btn btn-ghost cust-item ${eq ? 'equipped' : ''}" data-kind="${kind}" data-id="${item.id}" ${dis}>
        <span class="cust-meta"><span class="cust-name">${item.name}</span><span class="cust-desc">${item.desc}</span></span>
        <span class="cust-tag">${tag}</span>
      </button>`;
    }).join('');
    const card = ui.showOverlay(`
      <div class="eyebrow">customize</div>
      <h1>カスタマイズ</h1>
      <div class="ja">所持コイン: ${fmt(mainGame.coins)}</div>
      <div class="cust-sec">
        <div class="cust-title">Color Assist</div>
        <div class="cust-grid">
          <button class="btn btn-ghost cust-item ${u.colorPairs ? 'equipped' : ''}" id="cust-color-pairs">
            <span class="cust-meta"><span class="cust-name">ペア色分け</span><span class="cust-desc">足して 10 の組（1&9, 2&8, 3&7, 4&6）を同じ色で表示します</span></span>
            <span class="cust-tag">${u.colorPairs ? 'ON' : 'OFF'}</span>
          </button>
        </div>
      </div>
      <div class="cust-sec">
        <div class="cust-title">Board Theme</div>
        <div class="cust-grid">${renderItems('themes', u.theme)}</div>
      </div>
      <div class="cust-sec">
        <div class="cust-title">Sound Pack</div>
        <div class="cust-grid">${renderItems('sounds', u.sound)}</div>
      </div>
      <div class="actions"><button class="btn btn-primary" id="ov-back">戻る</button></div>`);
    card.querySelector('#cust-color-pairs').onclick = () => {
      ensureAudio();
      mainGame.setColorPairs(!mainGame.unlocks.colorPairs);
      applyCustomize();
      sound.select();
      showCustomize(back);
    };
    card.querySelectorAll('[data-kind]').forEach((b) => b.addEventListener('click', () => {
      ensureAudio();
      const kind = b.dataset.kind, id = b.dataset.id;
      const r = mainGame.buyCustomize(kind, id);
      if (!r.ok) { ui.toast(`コインが足りません（${fmt(r.price)} 必要）`, 2200); sound.invalid(); return; }
      applyCustomize();
      if (r.bought) { sound.lifeGain(); fx.fireworks(2); ui.toast(`${r.item.name} を解放しました！`, 2200); }
      else if (kind === 'sounds') sound.remove(4, 0.5);
      else sound.select();
      showCustomize(back);
    }));
    card.querySelector('#ov-back').onclick = back;
  }

  function showSlotTitle() {
    const s = slot.stats;
    const card = ui.showOverlay(`
      <div class="eyebrow">slot</div>
      <h1 class="big">THE TEN</h1>
      ${modeTabs()}
      <div class="ja mode-desc">貯めたコインで遊べるスロットです。リールを自分で止めて、合計 10 や TEN 揃いの BONUS を狙いましょう。</div>
      <div class="rows">
        <div class="row"><span class="k">所持コイン</span><span class="v">${fmt(game.coins)}</span></div>
        <div class="row"><span class="k">最高獲得</span><span class="v">${fmt(s.bestWin)}</span></div>
        <div class="row"><span class="k">回転 / BIG / REG</span><span class="v">${fmt(s.spins)} / ${s.bigs} / ${s.regs}</span></div>
        <div class="row"><span class="k">累計還元率</span><span class="v">${s.totalBet ? Math.round((s.totalWin / s.totalBet) * 100) + '%' : '·'}</span></div>
      </div>
      <div class="actions">
        <button class="btn btn-primary" id="ov-play">${slot.bonus ? `スロットを遊ぶ（${slot.bonus.kind === 'big' ? 'BIG' : 'REG'} BONUS 中）` : 'スロットを遊ぶ'}</button>
        <button class="btn btn-ghost" id="ov-rules">遊び方</button>
      </div>
      ${game.coins < CONFIG.slot.bets[0] ? '<div class="meta">コインはステージクリアやデイリーボーナスで貯まります。</div>' : ''}`);
    bindTabs(card);
    card.querySelector('#ov-play').onclick = showSlot;
    card.querySelector('#ov-rules').onclick = showRules;
  }

  function showRecords() {
    const best = game.progress.stageBest ?? {};
    const rows = stages.map((s) => {
      const b = best[s.stage];
      const r = game.progress.ranks[s.stage];
      const st = game.progress.stars[s.stage] ?? 0;
      return `<div class="row"><span class="k">STAGE ${pad2(s.stage)} <small>${s.cellsCount}マス</small></span><span class="v">${b ? fmt(b) : '·'} <span class="ranks"><span class="${r ?? ''}">${r ?? '·'}</span></span> <span class="rec-stars">${'★'.repeat(st)}${'☆'.repeat(3 - st)}</span></span></div>`;
    }).join('');
    const card = ui.showOverlay(`
      <div class="eyebrow">records · ${game.mode}</div>
      <h1>ステージ記録</h1>
      <div class="ja">ステージごとの最高スコア・ランク・スターです（ショップや必殺技を使ったステージは記録対象外です）。</div>
      <div class="rows rec-rows">${rows}</div>
      <div class="actions"><button class="btn btn-primary" id="ov-back">戻る</button></div>`);
    card.querySelector('#ov-back').onclick = showTitle;
  }

  function showRules() {
    const c = CONFIG, d = c.difficulty, h = c.hint;
    const card = ui.showOverlay(`
      <div class="eyebrow">how to play</div>
      <h1>遊び方</h1>
      <div class="rules">
        <p><b>基本ルール</b><br>
        <span class="ex">同じ数字</span>（4と4）か、<span class="ex">足して 10 になるペア</span>（3と7、1と9）をタップして消します。盤面の数字をすべて消せばステージクリアです。</p>
        <p><b>消せる位置</b><br>
        ・縦・横・斜めの一直線上にあり、間がすべて空マス（隣同士を含む）<br>
        ・行の右端から次の行の左端へ、間が空マスでつながっている位置</p>
        <p><b>＋ 追加（ADD）とクリアボーナス</b><br>
        残っている数字を末尾に追加します。ADD を使わずにクリアすると<b>プレイスコア 3 倍</b>（1回使用で 1.5 倍）の大きなボーナスが入ります。</p>

        <details>
          <summary>スコア・チェーン・FEVER・特殊マス</summary>
          <p><b>チェーン倍率</b>：連続で消すごとに倍率が +${c.chain.step}（最大 ×${c.chain.max}）。${c.chain.decayGraceMs / 1000}秒消さないとゲージが減ります。ADD を押すとリセットされます（手詰まりからの ADD は半分維持）。</p>
          <p><b>FEVER</b>：×${c.chain.max} に達すると ${c.fever.durationMs / 1000}秒間スコア ×${c.fever.pointMult}。ペアを消すと時間が延びます（最大 ${c.fever.maxTotalMs / 1000}秒）。終了時はチェーンが半分になります。</p>
          <p><b>配置・スピードボーナス</b>：縦 ×${d.vertical}、行またぎ ×${d.wrap}、斜め ×${d.diagonal}（間の空マスごとに加算）。素早く消すと QUICK（×${c.speed.quickMult}）・FAST（×${c.speed.fastMult}）が付きます。</p>
          <p><b>行消し・DIGIT CLEAR</b>：1行まるごと空にすると行が消えてボーナス。ある数字を盤面からすべて消し切ると DIGIT CLEAR ボーナスが入ります。上部の残数バーであと 1 手の数字と行を予告します。</p>
          <p><b>特殊マス</b>：<span class="ex">×2 GOLD</span> はスコア 2 倍（2枚同時で 4 倍）と +${c.special.goldCoins} コイン。<span class="ex">ターゲット（残り手数つき）</span>をカウント内に消すとボーナスと FEVER 延長が入ります。</p>
        </details>

        <details>
          <summary>ヒント・手詰まり・ライフ</summary>
          <p><b>ヒントの 3 段階</b>（各ステージ ${h.perStage} 回、FEVER 中は残り時間 −${c.fever.hintTimeCostMs / 1000}秒で発動）：<br>
          ・<span class="ex">ヒント</span>（×1〜）：ペアを 1 組表示（スコア半分、チェーン維持）。<br>
          ・<span class="ex">FLASH</span>（×${h.flashFrom}〜）：全ペアを一瞬表示（ゲージ半分）。<br>
          ・<span class="ex">SCOPE</span>（×${h.scopeFrom}〜・FEVER 中）：ペアがあるマスを 1 つ表示。相手を自分で探して消せば満額獲得、外すとペナルティ。</p>
          <p><b>手詰まりとギブアップ</b>：ADD が尽きるとボタンがギブアップに変わります。ギブアップはライフ −1 でスコアの半分が残ります。ライフ（${c.lives.start}つ）が尽きるとワールドの最初から再開します。</p>
        </details>

        <details>
          <summary>ゲームモード・ショップ・必殺技・スロット</summary>
          <p><b>CLASSIC</b>：倍率・FEVER・ライフなしの定番ルール。ADD は ${c.classic.addsPerStage} 回、手詰まりを即通知します。</p>
          <p><b>HARD</b>（NORMAL ワールド ${c.hard.unlockStage / c.worldSize} クリアで解放）：ADD ${c.hard.addsPerStage} 回・ライフ ${c.hard.rules.lives.max} の高難易度。スコア ×${c.hard.pointMult}・コイン ×${c.hard.coinMult}。ワールド開始時に GAMBIT カードを選びます。</p>
          <p><b>ROGUE</b>：ワールドごとに GAMBIT カードが最大 ${c.rogue.maxGambits} 枚まで積み上がります。コイン ×${c.rogue.coinMult}。</p>
          <p><b>DAILY / VS</b>：日替わり共通盤面（DAILY）と、合言葉で 2 台対戦できる VS モードがあります。</p>
          <p><b>ショップ・必殺技</b>：クリアで貯まったコインを使い、追加・ヒント・ライフ購入や、任意ペア消しの SNIPE SHOT（通常・HARD・ROGUE ${fmt(c.skill.normal.snipe)} / CLASSIC ${fmt(c.skill.classic.snipe)}）・1行全消しの LINE BREAK（${fmt(c.skill.normal.line)} / ${fmt(c.skill.classic.line)}）を使えます。</p>
          <p><b>SLOT</b>：コインを賭けて遊ぶスロットです。1〜2枚で中段、3〜4枚で横3ライン、5枚以上で5ライン有効。TEN×3 で BIG BONUS、★★★ で REG BONUS に入ります。</p>
        </details>
      </div>
      <div class="actions"><button class="btn btn-primary" id="ov-back">戻る</button></div>`);
    card.querySelector('#ov-back').onclick = showTitle;
  }

  function showMenu() {
    if (busy) return;
    if (game.stage?.status === 'play' && !vs.active) game.pause(Date.now());
    const inPlay = game.stage?.status === 'play';
    const gambitDesc = game.gambitList?.length
      ? game.gambitList.map((g) => g.name).join(' · ')
      : '';
    const statusLine = vs.active
      ? `VS 対戦中 · 合言葉 ${vs.code}`
      : dailyRun.active
        ? `DAILY ${dailyRun.dateKey} · コイン ${fmt(mainGame.coins)}`
        : `${game.mode.toUpperCase()}${gambitDesc ? ` · ${gambitDesc}` : ''} · コイン ${fmt(game.coins)}`;
    const card = ui.showOverlay(`
      <div class="eyebrow">menu</div>
      <h1>ポーズ</h1>
      <div class="ja">${statusLine}</div>
      <div class="actions">
        <button class="btn btn-primary" id="ov-back">ゲームに戻る</button>
        <button class="btn btn-ghost" id="ov-sound">効果音: ${sound.enabled ? 'ON' : 'OFF'}</button>
        <button class="btn btn-ghost" id="ov-bgm">BGM: ${bgm.label}</button>
        <button class="btn btn-ghost" id="ov-customize">カスタマイズ（テーマ・効果音）</button>
        ${inPlay && !vs.active && !dailyRun.active ? game.skillItems().map((e) => `<button class="btn btn-ghost" data-skill="${e.skill}" ${e.can ? '' : 'disabled'}>${e.skill === 'line' ? 'LINE BREAK（1行全消し）' : 'SNIPE SHOT（任意ペア消し）'}<small>${fmt(e.price)} コイン</small></button>`).join('') : ''}
        ${inPlay && !vs.active && !dailyRun.active && game.shopPrices.heart ? `<button class="btn btn-ghost" id="ov-buy-heart" ${game.shopItems().find((e) => e.item === 'heart')?.can ? '' : 'disabled'}>ライフ購入<small>${fmt(game.shopPrices.heart)} コイン · ♥${game.run.lives}/${game.cfg.lives.max}</small></button>` : ''}
        <button class="btn btn-ghost" id="ov-rules">遊び方</button>
        <button class="btn btn-ghost" id="ov-title">タイトルへ戻る</button>
        ${inPlay ? (vs.active
          ? '<button class="btn btn-danger" id="ov-giveup">対戦を終了する（スコア確定）</button>'
          : `<button class="btn btn-danger" id="ov-giveup">ギブアップ（${game.classic ? 'スコア半分残る' : 'ライフ −1 · 半分残る'}）</button>`) : ''}
      </div>`);
    const resumePlay = () => { if (!vs.active) game.resume(Date.now()); ui.hideOverlay(); };
    card.querySelector('#ov-back').onclick = resumePlay;
    card.querySelector('#ov-sound').onclick = () => { ensureAudio(); sound.setEnabled(!sound.enabled); soundLabel(); showMenu(); };
    if (game.stage?.skill) handle(game.cancelSkill());
    card.querySelector('#ov-bgm').onclick = () => { ensureAudio(); bgm.cycle(); showMenu(); };
    card.querySelector('#ov-customize').onclick = () => showCustomize(showMenu);
    card.querySelector('#ov-rules').onclick = () => { showRules(); document.getElementById('ov-back').onclick = showMenu; };
    card.querySelector('#ov-title').onclick = showTitle;
    card.querySelector('#ov-buy-heart')?.addEventListener('click', () => {
      confirmAction({
        eyebrow: 'shop',
        title: 'ライフを購入しますか？',
        message: `${fmt(game.shopPrices.heart)} コインを消費してライフを 1 つ回復します。このステージは最高スコア記録の対象外になります。`,
        okLabel: '購入する',
        okClass: 'btn-warn',
        onOk: () => handle(game.buy('heart')),
        onCancel: showMenu,
      });
    });
    card.querySelectorAll('[data-skill]').forEach((b) => b.addEventListener('click', () => {
      if (!vs.active) game.resume(Date.now());
      ui.hideOverlay();
      handle(game.armSkill(b.dataset.skill));
    }));
    card.querySelector('#ov-giveup')?.addEventListener('click', () => {
      confirmAction({
        eyebrow: vs.active ? 'vs' : 'give up',
        title: vs.active ? '対戦を終了しますか？' : 'ギブアップしますか？',
        message: vs.active
          ? '現在のスコアで確定して対戦を終了します。'
          : (game.classic ? 'このステージをやり直します。獲得スコアの半分は残ります。' : 'ライフを 1 つ失い、獲得スコアの半分が残ります。'),
        okLabel: vs.active ? '終了する' : 'ギブアップ',
        okClass: 'btn-danger',
        onOk: () => { if (vs.active) vsFinish('giveUp'); else handle(game.giveUp()); },
        onCancel: showMenu,
      });
    });
  }

  // ---------- VS(2 台対戦) ----------
  const vs = {
    active: false, link: null, host: false, code: '', setup: null, playing: false, clearing: false, finished: false,
    startAt: 0, endAt: 0, myFinal: null, rivalFinal: null, rival: { score: 0, mult: 1, left: 1, total: 1, done: false, gone: false },
    lastSync: 0, lastSent: '', world: 0, timeLimitMs: CONFIG.vs.defaultTimeLimit,
  };
  const vsEl = (id) => document.getElementById(id);
  const mmss = (ms) => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

  function showVsTitle() {
    const card = ui.showOverlay(`
      <div class="eyebrow">vs mode</div>
      <h1 class="big">THE TEN</h1>
      ${modeTabs()}
      <div class="ja mode-desc">2 台のスマホで同時にプレイし、制限時間内のスコアを競う対戦モードです。片方が部屋を作って合言葉を伝え、もう片方が入力して参加します。</div>
      <div class="actions">
        <button class="btn btn-primary" id="ov-create">部屋を作る</button>
        <div class="code-input"><input id="vs-code-in" type="text" inputmode="latin" autocapitalize="characters" autocomplete="off" maxlength="4" placeholder="合言葉"><button class="btn btn-ghost" id="ov-join">参加する</button></div>
        <button class="btn btn-ghost" id="ov-rules">遊び方</button>
      </div>`);
    bindTabs(card);
    card.querySelector('#ov-create').onclick = () => { ensureAudio(); vsCreate(); };
    card.querySelector('#ov-join').onclick = () => { ensureAudio(); vsJoin(normalizeCode(card.querySelector('#vs-code-in').value)); };
    card.querySelector('#vs-code-in').addEventListener('keydown', (e) => { if (e.key === 'Enter') card.querySelector('#ov-join').click(); });
    card.querySelector('#ov-rules').onclick = () => { showRules(); document.getElementById('ov-back').onclick = showTitle; };
  }

  function vsReset() {
    if (vs.link) { vs.link.close(); vs.link = null; }
    vs.active = false; vs.playing = false; vs.counting = false; vs.clearing = false; vs.finished = false;
    vs.setup = null; vs.myFinal = null; vs.rivalFinal = null;
    vs.rival = { score: 0, mult: 1, left: 1, total: 1, done: false, gone: false };
    vsEl('vs-bar').hidden = true;
    document.body.classList.remove('vs');
    ui.alignGrid();
  }
  function leaveVs() {
    if (vs.link) vs.link.send({ t: 'leave' });
    vsReset();
    game = mainGame;
    applyMode();
    if (game.run && game.stage && game.stage.status === 'play') redraw();
  }

  function vsWire(link) {
    link.on('data', (d) => vsOnData(d));
    link.on('close', () => vsRivalGone('相手との接続が切れました'));
    link.on('error', (msg) => ui.toast(msg, 3000));
  }

  async function vsCreate() {
    vsReset();
    vs.active = true; vs.host = true;
    const card = ui.showOverlay(`<div class="eyebrow">vs</div><h1>部屋を作成中</h1><div class="ja">接続の準備をしています…</div>`);
    for (let tries = 0; tries < 5; tries++) {
      vs.code = makeCode();
      vs.link = new VsLink();
      try { await vs.link.host(vs.code); break; }
      catch (e) {
        vs.link.close(); vs.link = null;
        if (e.retry && tries < 4) continue;
        card.innerHTML = `<div class="eyebrow">vs</div><h1>作成に失敗</h1><div class="ja">${e.message}</div><div class="actions"><button class="btn btn-primary" id="ov-back">戻る</button></div>`;
        card.querySelector('#ov-back').onclick = () => { vsReset(); showTitle(); };
        return;
      }
    }
    if (!vs.link) return;
    vsWire(vs.link);
    vs.link.on('open', () => { sound.lifeGain(); vibrate([20, 30, 20]); vs.link.send({ t: 'hello' }); showVsLobby(); });
    showVsLobby();
  }

  async function vsJoin(code) {
    if (code.length !== 4) { ui.toast('合言葉は 4 文字で入力してください'); sound.invalid(); return; }
    vsReset();
    vs.active = true; vs.host = false; vs.code = code;
    const card = ui.showOverlay(`<div class="eyebrow">vs</div><h1>参加中</h1><div class="ja">合言葉 ${code} の部屋を探しています…</div>`);
    vs.link = new VsLink();
    vsWire(vs.link);
    try { await vs.link.join(code); }
    catch (e) {
      vs.link.close(); vs.link = null;
      card.innerHTML = `<div class="eyebrow">vs</div><h1>参加に失敗</h1><div class="ja">${e.message}</div><div class="actions"><button class="btn btn-primary" id="ov-back">戻る</button></div>`;
      card.querySelector('#ov-back').onclick = () => { vsReset(); showTitle(); };
      return;
    }
    sound.lifeGain(); vibrate([20, 30, 20]);
    vs.link.send({ t: 'hello' });
    showVsLobby();
  }

  function showVsLobby() {
    if (!vs.active || vs.playing) return;
    const connected = !!(vs.link && vs.link.open);
    const totalWorlds = Math.ceil(stages.length / CONFIG.worldSize);
    const extraFrom = game.worldOf(Math.max(0, stages.findIndex((s) => s.extra)));
    const worldChips = Array.from({ length: totalWorlds }, (_, w) => {
      const def = stages[w * CONFIG.worldSize];
      const label = def.extra ? `EX${w + 1 - extraFrom}` : `W${w + 1}`;
      return `<button class="btn btn-ghost chip ${vs.world === w ? 'on' : ''}" data-world="${w}">${label}<small>${def.cellsCount}〜</small></button>`;
    }).join('');
    const timeChips = CONFIG.vs.timeLimits.map((ms) => `<button class="btn btn-ghost chip ${vs.timeLimitMs === ms ? 'on' : ''}" data-time="${ms}">${mmss(ms)}</button>`).join('');
    const card = ui.showOverlay(`
      <div class="eyebrow">vs · room</div>
      <h1>${vs.host ? '対戦ルーム' : '入室しました'}</h1>
      <div class="code">${vs.code}</div>
      <div class="ja">${vs.host
        ? (connected ? '相手が参加しました。ワールドと制限時間を選んで開始してください。' : 'この合言葉を相手に伝えてください。参加を待っています…')
        : (connected ? 'ホストが対戦を開始するのを待っています…' : '接続中…')}</div>
      ${vs.host ? `<div class="ja" style="margin-top:10px">ワールド</div><div class="opts">${worldChips}</div><div class="ja">制限時間</div><div class="opts">${timeChips}</div>` : ''}
      <div class="actions">
        ${vs.host ? `<button class="btn btn-primary" id="ov-start" ${connected ? '' : 'disabled'}>対戦スタート</button>` : ''}
        <button class="btn btn-ghost" id="ov-title">退出してタイトルへ</button>
      </div>`);
    card.querySelectorAll('[data-world]').forEach((b) => b.addEventListener('click', () => { vs.world = Number(b.dataset.world); sound.select(); showVsLobby(); }));
    card.querySelectorAll('[data-time]').forEach((b) => b.addEventListener('click', () => { vs.timeLimitMs = Number(b.dataset.time); sound.select(); showVsLobby(); }));
    card.querySelector('#ov-start')?.addEventListener('click', () => vsHostStart());
    card.querySelector('#ov-title').onclick = () => { leaveVs(); showTitle(); };
  }

  function vsHostStart() {
    if (!vs.host || !vs.link?.open) return;
    const pick = pickBoard(stages, vs.world, CONFIG.worldSize);
    const setup = makeSetup(pick, { timeLimitMs: vs.timeLimitMs, world: vs.world });
    vs.link.send({ t: 'setup', setup });
    vsBegin(setup);
  }

  function vsOnData(d) {
    switch (d.t) {
      case 'hello': if (!vs.playing && !vs.counting) showVsLobby(); break;
      case 'setup': if (!vs.host) vsBegin(d.setup); break;
      case 'state': {
        vs.rival.score = d.score; vs.rival.mult = d.mult; vs.rival.left = d.left;
        vs.rival.total = Math.max(d.total ?? 1, d.left ?? 0);
        vs.rival.fever = !!d.fever;
        vsRenderBar();
        break;
      }
      case 'final': {
        vs.rivalFinal = d;
        vs.rival.done = true; vs.rival.score = d.score;
        vsRenderBar();
        if (vs.finished) showVsResult();
        else ui.toast(`相手がスコアを確定しました：${fmt(d.score)}`, 2500);
        break;
      }
      case 'leave': vsRivalGone('相手が退出しました'); break;
      default: break;
    }
  }

  function vsRivalGone(why) {
    if (!vs.active || vs.rival.gone) return;
    vs.rival.gone = true;
    if (vs.playing && !vs.finished) { ui.toast(`${why}。このまま自分のスコアを確定できます`, 3000); vsRenderBar(); return; }
    if (vs.finished || vs.myFinal) { showVsResult(); return; }
    ui.toast(why, 2500);
    if (vs.host) showVsLobby(); else { leaveVs(); titleTab = 'vs'; showTitle(); }
  }

  async function vsBegin(setup) {
    if (vs.counting) return;
    const gen = navGen;
    vs.counting = true;
    titleShown = false;
    vs.setup = setup; vs.playing = false; vs.clearing = false; vs.finished = false; vs.myFinal = null; vs.rivalFinal = null;
    vs.rival = { ...vs.rival, score: 0, mult: 1, left: setup.cellsCount, total: setup.cellsCount, done: false };
    const def = stageDefFrom(setup);
    const vsGame = new Game([def], { ...CONFIG, vsMode: true, lives: { max: 1, start: 1 } }, null);
    busy = true;
    const card = ui.showOverlay(`<div class="eyebrow">vs · stage ${pad2(setup.stage)} · ${mmss(setup.timeLimitMs)}</div><div class="count" id="vs-count">3</div><div class="ja" style="text-align:center">制限時間内にハイスコアを目指しましょう！</div>`);
    const steps = Math.round(CONFIG.vs.countdownMs / 1000);
    for (let k = steps; k >= 1; k--) {
      if (gen !== navGen) { vs.counting = false; return; }
      card.querySelector('#vs-count').textContent = String(k);
      sound.select();
      await sleep(1000);
    }
    if (gen !== navGen) { vs.counting = false; return; }
    card.querySelector('#vs-count').textContent = 'GO';
    sound.stageClear();
    await sleep(350);
    if (gen !== navGen) { vs.counting = false; return; }
    busy = false;
    game = vsGame;
    document.body.classList.add('vs');
    applyMode();
    vs.startAt = Date.now(); vs.endAt = vs.startAt + setup.timeLimitMs;
    vs.playing = true; vs.counting = false; vs.lastSent = '';
    vsEl('vs-bar').hidden = false;
    vsRenderBar();
    handle(game.newRun(0));
    ui.alignGrid();
  }

  function vsRenderBar() {
    if (!vs.active || !vs.playing) return;
    const left = vs.endAt - Date.now();
    const t = vsEl('vs-time');
    t.textContent = mmss(left);
    t.classList.toggle('low', left <= 15000 && !vs.finished && !vs.clearing);
    vsEl('vs-rscore').textContent = fmt(vs.rival.score);
    vsEl('vs-rmult').textContent = vs.rival.fever ? 'FEVER' : `×${Number(vs.rival.mult).toFixed(1)}`;
    const total = Math.max(1, vs.rival.total, vs.rival.left);
    const pct = Math.max(0, Math.min(100, Math.round((1 - vs.rival.left / total) * 100)));
    vsEl('vs-rprog').style.width = `${pct}%`;
    const st = vsEl('vs-rstate');
    st.className = 'vs-rstate' + (vs.rival.gone ? ' gone' : vs.rival.done ? ' done' : '');
    st.textContent = vs.rival.gone ? '切断' : vs.rival.done ? '終了' : `残${vs.rival.left}`;
  }

  function vsTick() {
    if (!vs.playing) return;
    const now = Date.now();
    vsRenderBar();
    if (!vs.finished && !vs.clearing && now >= vs.endAt) { vsFinish('time'); return; }
    if (!vs.finished && !vs.clearing && vs.link?.open && now - vs.lastSync >= CONFIG.vs.syncMs && game.stage) {
      const left = game.stage.board.filter((c) => c !== 0).length;
      const total = Math.max(vs.setup.cellsCount, left);
      const msg = { t: 'state', score: game.run.score, mult: Number(game.multiplier.toFixed(1)), left, total, fever: game.inFever };
      const key = JSON.stringify(msg);
      if (key !== vs.lastSent) { vs.link.send(msg); vs.lastSent = key; }
      vs.lastSync = now;
    }
  }

  async function onVsClear(ev) {
    const gen = navGen;
    vs.clearing = true;   // 演出待機中に時間切れ判定が割り込むのを防ぐ
    busy = true;
    sound.stageClear(); fx.fireworks(ev.perfect ? 9 : 6); punch();
    const remain = Math.max(0, vs.endAt - Date.now());
    const timeBonus = Math.floor(remain / 1000) * CONFIG.vs.timeBonusPerSec;
    game.run.score += timeBonus;
    const cx = innerWidth / 2, cy = innerHeight * 0.4;
    fx.floatText(cx, cy, 'ALL CLEAR', { color: PALETTE.amber, size: 40, dy: -30, life: 2.0 });
    fx.floatText(cx, cy + 44, `TIME BONUS +${fmt(timeBonus)}`, { color: PALETTE.green, size: 19, dy: -28, life: 2.0 });
    ui.renderHud(game);
    await sleep(1200);
    if (gen !== navGen) return;
    busy = false;
    vsFinish('clear', { timeBonus, perfect: ev.perfect });
  }

  function vsFinish(reason, extra = {}) {
    if (!vs.playing || vs.finished) return;
    vs.finished = true;
    vs.clearing = false;
    if (game.stage && game.stage.status === 'play') game.stage.status = 'failed';
    vs.myFinal = { t: 'final', score: game.run.score, maxMult: game.multiplierFor(game.run.maxChain ?? 0), reason, ...extra };
    if (vs.link?.open) vs.link.send(vs.myFinal);
    vsRenderBar();
    if (reason === 'time') { sound.feverEnd(); vibrate([80, 50, 80]); fx.flash('rgba(255,255,255,0.18)'); }
    if (vs.rivalFinal || vs.rival.gone) { showVsResult(); return; }
    const card = ui.showOverlay(`
      <div class="eyebrow">vs · ${reason === 'time' ? 'time up' : reason === 'clear' ? 'all clear' : 'finished'}</div>
      <h1 class="big">${fmt(vs.myFinal.score)}</h1>
      <div class="ja">スコアを確定しました。相手が終わるのを待っています…（相手 ${fmt(vs.rival.score)} / 残り ${vs.rival.left} マス）</div>
      <div class="actions"><button class="btn btn-ghost" id="ov-title">退出してタイトルへ</button></div>`);
    card.querySelector('#ov-title').onclick = () => { leaveVs(); showTitle(); };
  }

  function showVsResult(replay = false) {
    vs.playing = false;
    const me = vs.myFinal?.score ?? 0;
    const rv = vs.rivalFinal?.score ?? null;
    const gone = rv === null;
    const win = gone ? null : me > rv ? 'win' : me < rv ? 'lose' : 'draw';
    const title = gone ? '無効試合' : win === 'win' ? 'YOU WIN' : win === 'lose' ? 'YOU LOSE' : 'DRAW';
    if (!replay) {
      if (win === 'win') { sound.perfect(0); fx.fireworks(8); } else if (win === 'lose') sound.fail(); else sound.stageClear();
    }
    const reasonText = { time: '時間切れ', clear: '全消しクリア', giveUp: '途中終了', stuck: '手詰まり' };
    const card = ui.showOverlay(`
      <div class="eyebrow">vs · stage ${pad2(vs.setup.stage)} · ${mmss(vs.setup.timeLimitMs)}</div>
      <h1 class="big ${win === 'win' ? 'vs-win' : win === 'lose' ? 'vs-lose' : ''}">${title}</h1>
      <div class="vs-scores">
        <div class="side ${win === 'win' ? 'win' : ''}"><div class="who">あなた</div><div class="pts">${fmt(me)}</div></div>
        <div class="side ${win === 'lose' ? 'win' : ''}"><div class="who">相手</div><div class="pts">${gone ? '—' : fmt(rv)}</div></div>
      </div>
      <div class="rows">
        <div class="row"><span class="k">終了理由（自分 / 相手）</span><span class="v">${reasonText[vs.myFinal?.reason] ?? '·'}${vs.myFinal?.perfect ? ' (PERFECT)' : ''} / ${gone ? '切断' : (reasonText[vs.rivalFinal.reason] ?? '·')}</span></div>
        <div class="row"><span class="k">最高倍率（自分 / 相手）</span><span class="v">×${(vs.myFinal?.maxMult ?? 1).toFixed(1)} / ${gone ? '·' : '×' + Number(vs.rivalFinal.maxMult ?? 1).toFixed(1)}</span></div>
        ${vs.myFinal?.timeBonus ? `<div class="row"><span class="k">残り時間ボーナス</span><span class="v plus">+${fmt(vs.myFinal.timeBonus)}</span></div>` : ''}
      </div>
      <div class="actions">
        ${vs.rival.gone ? '<div class="ja">相手が退出しました。もう一度対戦するにはタイトルから部屋を作り直してください。</div>' : ''}
        ${vs.host && !vs.rival.gone ? '<button class="btn btn-primary" id="ov-rematch">もう一度対戦する</button>' : ''}
        ${!vs.host && !vs.rival.gone ? '<div class="ja">ホストが再戦を押すと次の対戦が始まります。</div>' : ''}
        <button class="btn btn-ghost" id="ov-review">感想戦（手の評価）</button>
        <button class="btn btn-ghost" id="ov-title">退出してタイトルへ</button>
      </div>`);
    card.querySelector('#ov-rematch')?.addEventListener('click', () => { vs.playing = false; showVsLobby(); });
    card.querySelector('#ov-review').onclick = () => showReview(() => showVsResult(true));
    card.querySelector('#ov-title').onclick = () => { leaveVs(); showTitle(); };
  }

  // ---------- 入力(スクロール時の誤タップ・必殺技誤爆を防止) ----------
  let tapStart = null;
  ui.board.addEventListener('pointerdown', (e) => {
    const el = e.target.closest('.cell');
    if (!el || overlayOpen() || slotActive) return;
    ensureAudio();
    tapStart = {
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      scrollTop: ui.boardWrap.scrollTop,
      pos: Number(el.dataset.pos),
      el,
    };
  });
  ui.board.addEventListener('pointerup', (e) => {
    if (!tapStart || tapStart.id !== e.pointerId) return;
    const s = tapStart;
    tapStart = null;
    if (overlayOpen() || slotActive) return;
    const moved = Math.hypot(e.clientX - s.x, e.clientY - s.y);
    const scrolled = Math.abs(ui.boardWrap.scrollTop - s.scrollTop);
    if (moved > 10 || scrolled > 4) return;
    if (busy) {
      if (!s.el.classList.contains('empty') && !s.el.classList.contains('removing')) queuedTap = s.pos;
      return;
    }
    handle(game.tap(s.pos, Date.now()));
  });
  ui.board.addEventListener('pointercancel', () => { tapStart = null; });
  // キーボード操作(Enter / Space)でのタップにも対応
  ui.board.addEventListener('click', (e) => {
    if (e.detail !== 0) return;   // ポインタ由来の click は pointerup で処理済み
    const el = e.target.closest('.cell');
    if (!el || busy || overlayOpen() || slotActive) return;
    ensureAudio();
    handle(game.tap(Number(el.dataset.pos), Date.now()));
  });

  document.getElementById('btn-add').onclick = () => {
    if (busy || overlayOpen()) return;
    ensureAudio();
    const shop = game.shopItems().find((e) => e.item === 'add');
    if (vs.active && game.stage?.addsLeft <= 0) {
      confirmAction({
        eyebrow: 'vs',
        title: '対戦を終了しますか？',
        message: '現在のスコアで確定して対戦を終了します。',
        okLabel: '終了する',
        okClass: 'btn-danger',
        onOk: () => vsFinish('giveUp'),
      });
      return;
    }
    if (!dailyRun.active && game.stage?.addsLeft <= 0 && shop && shop.can) {
      confirmAction({
        eyebrow: 'shop',
        title: 'ADD を購入しますか？',
        message: `${fmt(shop.price)} コインで ADD を 1 回購入します。このステージは最高スコア記録の対象外になります。`,
        okLabel: '購入する',
        okClass: 'btn-warn',
        onOk: () => handle(game.buy('add')),
      });
      return;
    }
    if (game.stage?.addsLeft <= 0) {
      confirmAction({
        eyebrow: 'give up',
        title: 'ギブアップしますか？',
        message: game.classic ? '新しい盤面でやり直します。獲得スコアの半分は残ります。' : 'ライフを 1 つ失い、獲得スコアの半分が残ります。',
        okLabel: 'ギブアップ',
        okClass: 'btn-danger',
        onOk: () => handle(game.useAdd(Date.now())),
      });
      return;
    }
    handle(game.useAdd(Date.now()));
  };
  document.getElementById('btn-hint').onclick = () => {
    if (busy || overlayOpen()) return;
    ensureAudio();
    const shop = game.shopItems().find((e) => e.item === 'hint');
    if (!dailyRun.active && game.stage?.hintsLeft <= 0 && shop && shop.can) {
      confirmAction({
        eyebrow: 'shop',
        title: 'ヒントを購入しますか？',
        message: `${fmt(shop.price)} コインでヒントを 1 回購入します。このステージは最高スコア記録の対象外になります。`,
        okLabel: '購入する',
        okClass: 'btn-warn',
        onOk: () => handle(game.buy('hint')),
      });
      return;
    }
    handle(game.useHint(Date.now()));
  };
  document.getElementById('btn-menu').onclick = () => {
    if (busy || overlayOpen()) return;
    showMenu();
  };

  // Escape キーでポーズ・キャンセル系モーダルを閉じる
  addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !overlayOpen()) return;
    const cancel = document.querySelector('#overlay-card #ov-cancel') || document.querySelector('#overlay-card #ov-back');
    if (cancel && !titleShown) cancel.click();
  });

  soundLabel();

  if (location.hostname === '127.0.0.1' || location.hostname === 'localhost') globalThis.__ten = { get game() { return game; }, bgm, sound, vs, dailyRun };

  // ---------- 起動 ----------
  applyCustomize();
  applyMode();
  if (game.run && game.stage && game.stage.status === 'play') redraw();
  showTitle();

  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

boot().catch((err) => {
  document.body.insertAdjacentHTML('beforeend', `<pre style="color:#f87171;padding:16px;font:12px monospace">起動に失敗しました: ${err?.message ?? err}</pre>`);
  console.error(err);
});
