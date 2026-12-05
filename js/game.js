// ゲームの進行(ルールの上に乗る層)。
//   rules.js   … Board の純粋な操作(Haskell と同じ)
//   scoring.js … 道の種類・速さによる倍率(JavaScript だけ)
//   solver.js  … 全消し手順の探索(Add の並びを選ぶ)
//   game.js    … Run・Stage・Chain・FEVER・Hint・Heart・Score・保存   ← このファイル
//   main.js    … 画面・演出・音とのつなぎ
//
// 設計: 各操作(tap / useAdd / useHint / tick …)は状態を更新し、「起きたこと」をイベントの配列で返す。
// 演出や音はイベントを見て動くので、ゲームの判断と見せ方が分かれる。
//
// Dead End(消せる Pair がない)の扱い: ゲームは自分からは教えない。
//   Add を押す     … Dead End なら「仕方ない」ので Chain を半分残す。Pair が残っていたのに押すと途切れる。
//   Hint を押す    … Dead End なら「まだあると思い込んでいた」ので、Chain 半分と減点。
//   Add が尽きたら … ADD ボタンは GIVE UP になる。押せば Heart −1 で Stage 得点の半分は残る。
//                    それに気づかず Hint を押すと Heart −1、Stage 得点を全部失い、さらに減点。
//
// Hint は Chain 倍率で性格が変わる(3 段階。cfg.hint):
//   HINT  (低倍率) … Pair を 1 組示す。示された Pair は得点半分、Chain は維持(増えない)。
//   FLASH (中倍率) … 消せる Pair を全部一瞬だけ光らせる。ゲージが半分に減る。
//   SCOPE (高倍率・FEVER) … 相手のいるタイルを 1 枚光らせる。相手は自分で探す。
//                    外すと 1 回目 Chain −3、2 回目で Chain 半分。光ったタイルを使わず別の Pair を消しても Chain 半分。
//
// 時間: tap と tick は現在時刻(ミリ秒)を受け取る。Chain は時間で減り(ゲージ)、FEVER と FLASH は時間で終わる。
//
// モード: NORMAL・CLASSIC(cfg.classic)・HARD(cfg.hard)。記録(progress)と進行中の Run はモードごとに別の枠(slots)に持つ。
//   CLASSIC は本家に近い遊び方: 倍率 ×1 固定、ゲージ・FEVER・Speed・Heart なし、Dead End はすぐ知らせる、
//   Add は 5 回、Hint は 1 段階だけ。Perfect は Add も Hint も使わないこと。

import { validPairs, removePair, collapseRows, isCleared, matches, connected, rows, numbers, rowOf, WIDTH } from './rules.js';
import { pathInfo, difficultyMult, speedTier } from './scoring.js';
import { chooseAddition, seededRand } from './solver.js';
import { makeQuest, updateQuest } from './quest.js';
import { GAMBITS, composeConfig, pickGambits } from './gambit.js';

const RANKS = ['C', 'B', 'A', 'S'];
const rankIndex = (r) => RANKS.indexOf(r);

export const MODES = ['normal', 'classic', 'hard', 'rogue'];
const emptyProgress = () => ({ maxStage: 0, stars: {}, ranks: {}, attempts: {}, bestScore: 0, runs: 0, quests: {}, stageBest: {} });
const defaultUnlocks = () => ({ themes: ['midnight'], sounds: ['synth'], theme: 'midnight', sound: 'synth', colorPairs: false });

/** 盤面に特殊タイル(GOLD / 導火線)を配置する。全消し条件を変えない位置メタデータ。 */
export function placeSpecials(cfg, stageNum, board, { classic = false } = {}) {
  const sp = cfg.special;
  if (!sp || classic || cfg.vsMode || board.length < 10) return {};
  // 盤面の下半分に配置し、上を崩して道を通し高倍率で抜く作戦を作る
  const startPos = Math.floor(board.length / 2);
  const candidates = [];
  for (let p = startPos; p < board.length; p++) if (board[p] !== 0) candidates.push(p);
  if (candidates.length === 0) return {};
  let s = ((stageNum * 2654435761 + board.length * 1013904223) >>> 0) || 1;
  const rnd = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
  for (let i = candidates.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [candidates[i], candidates[j]] = [candidates[j], candidates[i]];
  }
  const out = {};
  const goldN = Math.min(sp.goldCount ?? 0, candidates.length);
  for (let k = 0; k < goldN; k++) out[candidates[k]] = { type: 'gold' };
  const fuseN = Math.min((sp.fuseCount ?? 0) + (board.length >= 60 ? 1 : 0), Math.max(0, candidates.length - goldN));
  for (let k = 0; k < fuseN; k++) out[candidates[goldN + k]] = { type: 'fuse', left: sp.fuseTurns ?? 6 };
  return out;
}

/** 行の縮約にあわせて特殊タイルの位置を上に詰める。consumed に含まれる位置は除く。 */
export function shiftSpecials(specials, clearedRows, consumed = []) {
  if (!specials) return {};
  const drop = new Set(consumed);
  const clearedSet = new Set(clearedRows);
  const out = {};
  for (const [k, v] of Object.entries(specials)) {
    const p = Number(k);
    if (drop.has(p)) continue;
    const r = rowOf(p);
    if (clearedSet.has(r)) continue;
    let above = 0;
    for (const cr of clearedRows) if (cr < r) above += 1;
    out[p - above * WIDTH] = v;
  }
  return out;
}

export class Game {
  constructor(stages, config, storage = globalThis.localStorage) {
    this.stages = stages;
    this.cfg = config;
    this.storage = storage;
    this.mode = 'normal';
    // モードごとの枠: 記録(progress)と進行中の Run(無ければ null)
    this.slots = Object.fromEntries(MODES.map((m) => [m, { progress: emptyProgress(), run: null }]));
    this.coins = 0;          // Coin(モード共通。ショップとスロットとカスタマイズで使う)
    this.slotStats = {};     // スロットの記録(slot.js が使う。ここでは保存するだけ)
    this.daily = { last: null, streak: 0 };   // デイリーボーナス: 最後に受け取った日の鍵と、連続日数
    this.dailyChallenge = {};                 // 日替わりチャレンジの記録 { [dateKey]: { bestScore, rank, stars, moves, maxMult, perfect, plays } }
    this.unlocks = defaultUnlocks();          // Coin で開放したテーマ・音色・ペア色分け設定
    this.load();
  }

  // ---------- 保存 ----------
  load() {
    try {
      const raw = this.storage?.getItem(this.cfg.storageKey);
      if (!raw) return;
      const data = JSON.parse(raw);
      if (data.slots) {
        for (const m of MODES) {
          if (!data.slots[m]) continue;
          this.slots[m].progress = { ...emptyProgress(), ...(data.slots[m].progress ?? {}) };
          this.slots[m].run = data.slots[m].run ?? null;
        }
        if (MODES.includes(data.mode)) this.mode = data.mode;
        this.coins = Math.max(0, Math.floor(data.coins ?? 0));
        this.slotStats = data.slotStats ?? {};
        if (data.daily) this.daily = { last: data.daily.last ?? null, streak: Math.max(0, Math.floor(data.daily.streak ?? 0)) };
        if (data.dailyChallenge && typeof data.dailyChallenge === 'object') this.dailyChallenge = data.dailyChallenge;
        if (data.unlocks && typeof data.unlocks === 'object') {
          const d = defaultUnlocks();
          this.unlocks = {
            themes: Array.isArray(data.unlocks.themes) ? [...new Set(['midnight', ...data.unlocks.themes])] : d.themes,
            sounds: Array.isArray(data.unlocks.sounds) ? [...new Set(['synth', ...data.unlocks.sounds])] : d.sounds,
            theme: data.unlocks.theme ?? d.theme,
            sound: data.unlocks.sound ?? d.sound,
            colorPairs: !!data.unlocks.colorPairs,
          };
        }
      } else {
        // 旧形式(モードが無いころの保存)は NORMAL の記録として読む。relax の印は捨てる
        if (data.progress) { const { relax, ...p } = data.progress; this.slots.normal.progress = { ...emptyProgress(), ...p }; }
        if (data.run) this.slots.normal.run = data.run;
      }
    } catch { /* 壊れていたら初期状態で始める */ }
  }
  save() {
    try {
      this.storage?.setItem(this.cfg.storageKey, JSON.stringify({
        mode: this.mode, slots: this.slots, coins: this.coins, slotStats: this.slotStats,
        daily: this.daily, dailyChallenge: this.dailyChallenge, unlocks: this.unlocks,
      }));
    } catch { /* 保存できない環境では無視 */ }
  }

  // ---------- 参照 ----------
  get progress() { return this.slots[this.mode].progress; }
  set progress(v) { this.slots[this.mode].progress = v; }
  get run() { return this.slots[this.mode].run; }
  set run(v) { this.slots[this.mode].run = v; }
  get classic() { return this.mode === 'classic'; }
  get hard() { return this.mode === 'hard'; }
  get rogue() { return this.mode === 'rogue'; }
  /** HARD は NORMAL で cfg.hard.unlockStage 個の Stage を Clear すると開放 */
  get hardUnlocked() { return (this.slots.normal?.progress.maxStage ?? 0) >= this.baseCfg.hard.unlockStage; }
  /** 設定。HARD / ROGUE のときだけ GAMBIT を合成したものを返す(組み替えは札が変わったときだけ) */
  get cfg() {
    if ((this.mode !== 'hard' && this.mode !== 'rogue') || !this.baseCfg.hard) return this.baseCfg;
    const ids = this.mode === 'hard'
      ? (this.run?.gambit ? [this.run.gambit] : [])
      : (this.run?.gambits ?? []);
    const key = `${this.mode}:${ids.join(',')}`;
    if (!this._modCfg || this._modKey !== key) {
      this._modCfg = composeConfig(this.baseCfg, ids, { hard: this.mode === 'hard' });
      this._modKey = key;
    }
    return this._modCfg;
  }
  set cfg(v) { this.baseCfg = v; this._modCfg = null; }
  /** いま有効な GAMBIT 一覧(配列)。 */
  get gambitList() {
    const ids = this.rogue ? (this.run?.gambits ?? []) : (this.run?.gambit ? [this.run.gambit] : []);
    return ids.map((id) => GAMBITS.find((g) => g.id === id)).filter(Boolean);
  }
  /** 選んでいる GAMBIT(HARD はその 1 枚、ROGUE は最後に選んだ 1 枚、無ければ null) */
  get gambit() {
    const list = this.gambitList;
    return list.length ? list[list.length - 1] : null;
  }
  /** まだ選んでいない GAMBIT の候補(World の始め)。無ければ null */
  get pendingGambit() {
    if ((!this.hard && !this.rogue) || !this.run || !(this.run.gambitOffer?.length)) return null;
    if (this.hard && this.run.gambit) return null;
    if (this.rogue && !this.run.gambitPending) return null;
    return this.run.gambitOffer.map((id) => GAMBITS.find((g) => g.id === id)).filter(Boolean);
  }
  /** GAMBIT を 1 枚選ぶ。今の Stage の Add・Hint(まだ使っていなければ)と Heart の上限にすぐ効く */
  chooseGambit(id, now = Date.now()) {
    if ((!this.hard && !this.rogue) || !this.run || !(this.run.gambitOffer ?? []).includes(id)) return [];
    if (this.hard && this.run.gambit) return [];
    if (this.rogue && !this.run.gambitPending) return [];
    if (this.rogue) {
      const cap = this.baseCfg.rogue?.maxGambits ?? 4;
      const next = [...(this.run.gambits ?? []).filter((x) => x !== id), id];
      this.run.gambits = next.slice(-cap);
      this.run.gambit = id;
      this.run.gambitPending = false;
    } else {
      this.run.gambit = id;
      this.run.gambits = [id];
      this.run.gambitPending = false;
    }
    const cfg = this.cfg, st = this.stage;
    if (st && st.status === 'play') {
      if (st.addsUsed === 0 && !(st.addsBought)) {
        const adds = this.hard ? cfg.hard.addsPerStage : Math.max(0, this.stageDef.adds + (cfg.bonusAddsDelta ?? 0));
        st.addsLeft = adds; st.addsTotal = adds;
      }
      if (st.hintsUsed === 0 && !(st.hintsBought)) st.hintsLeft = cfg.hint.perStage;
      if (st.chain > 0) { st.lastRemoveAt = now; st.decayed = 0; }
      if (st.history.length === 0) st.specials = placeSpecials(cfg, this.stageDef.stage, st.board, { classic: this.classic });
      // Hint 0 の札を選んだら「Hint を使わずに Clear」のお題は意味が無いので出し直す
      if (cfg.hint.perStage === 0 && st.quest?.type === 'noHint') st.quest = makeQuest(cfg, this.stageDef.stage, st.board, { exclude: ['noHint'] });
    }
    this.run.lives = Math.min(this.run.lives, cfg.lives.max);
    this.save();
    return [{ type: 'gambitChosen', gambit: this.gambit, gambits: this.gambitList }];
  }
  /** モードを切り替える(Title から)。各モードの記録と Run はそのまま残る。 */
  setMode(mode) { if (mode === 'hard' && !this.hardUnlocked) return; if (MODES.includes(mode)) { this.mode = mode; this.save(); } }
  /** Coin を足す(負の値で引く)。残高は 0 未満にならない。 */
  addCoins(n) { this.coins = Math.max(0, Math.floor(this.coins + n)); this.save(); return this.coins; }

  // ---------- 恒久カスタマイズ(Coin 開放) ----------
  buyCustomize(kind, id) {
    const list = this.baseCfg.customize?.[kind];
    const item = list?.find((x) => x.id === id);
    if (!item) return { ok: false, reason: 'unknown' };
    const owned = this.unlocks[kind] ?? [];
    const equipKey = kind === 'themes' ? 'theme' : 'sound';
    if (owned.includes(id)) {
      this.unlocks[equipKey] = id;
      this.save();
      return { ok: true, bought: false, item, coins: this.coins };
    }
    if (this.coins < item.price) return { ok: false, reason: 'coins', price: item.price, coins: this.coins };
    this.coins -= item.price;
    this.unlocks[kind] = [...owned, id];
    this.unlocks[equipKey] = id;
    this.save();
    return { ok: true, bought: true, item, coins: this.coins };
  }
  setColorPairs(on) {
    this.unlocks.colorPairs = !!on;
    this.save();
  }
  recordDailyResult(dateKey, res) {
    const prev = this.dailyChallenge[dateKey];
    const plays = (prev?.plays ?? 0) + 1;
    const improved = !prev || res.score > prev.bestScore;
    this.dailyChallenge[dateKey] = improved
      ? { bestScore: res.score, rank: res.rank, stars: res.stars, moves: res.moves, maxMult: res.maxMult, perfect: !!res.perfect, plays }
      : { ...prev, plays };
    this.save();
    return { improved, record: this.dailyChallenge[dateKey] };
  }

  // ---------- デイリーボーナス ----------
  /** その時刻が属する「日」の鍵。朝 resetHour 時で切り替わる(夜中に 2 回受け取れないように) */
  dailyKey(now = Date.now()) {
    const d = new Date(now - (this.cfg.daily?.resetHour ?? 4) * 3600e3);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }
  /** いま受け取れるか、何日目か、いくらか。 */
  dailyStatus(now = Date.now()) {
    const rewards = this.cfg.daily?.rewards ?? [];
    const key = this.dailyKey(now);
    const claimed = this.daily.last === key;
    const continued = this.daily.last === this.dailyKey(now - 86400e3);   // 前の日に受け取っていれば連続
    const streak = claimed ? this.daily.streak : continued ? this.daily.streak + 1 : 1;
    const day = rewards.length ? (streak - 1) % rewards.length : 0;
    return { available: !claimed && rewards.length > 0, day: day + 1, days: rewards.length, reward: rewards[day] ?? 0, streak, key };
  }
  /** 受け取る。すでに受け取った日なら null。 */
  claimDaily(now = Date.now()) {
    const s = this.dailyStatus(now);
    if (!s.available) return null;
    this.daily = { last: s.key, streak: s.streak };
    this.coins = Math.max(0, Math.floor(this.coins + s.reward));
    this.save();
    return { type: 'daily', day: s.day, days: s.days, reward: s.reward, streak: s.streak, coins: this.coins };
  }
  /** ショップの品物と値段(いまのモード)。 */
  get shopPrices() { return this.cfg.shop[this.mode] ?? {}; }
  /** いま買える品物の一覧 [{ item, price, can }]。can は Coin が足りて、かつ買う意味がある(残り 0 など)とき。 */
  shopItems() {
    const st = this.stage, p = this.shopPrices, out = [];
    if (!st || st.status !== 'play' || this.cfg.vsMode || this.cfg.dailyChallenge) return out;
    if (p.hint) out.push({ item: 'hint', price: p.hint, can: this.coins >= p.hint && st.hintsLeft <= 0 && !st.fever });
    if (p.add) out.push({ item: 'add', price: p.add, can: this.coins >= p.add && st.addsLeft <= 0 });
    if (p.heart) out.push({ item: 'heart', price: p.heart, can: this.coins >= p.heart && this.run.lives < this.cfg.lives.max });
    return out;
  }
  /**
   * ショップで買う。買った Add・Hint は温存 Bonus と投資に数えない(addsBought / hintsBought)。
   * 買った Add を使えば Perfect は失い、買った Hint を使えば Quest「Hint を使わずに Clear」は失敗になる(通常の Add / Hint と同じ扱い)。
   */
  buy(item) {
    const st = this.stage;
    const entry = this.shopItems().find((e) => e.item === item);
    if (!entry) return [{ type: 'noShop', item }];
    if (!entry.can) return [{ type: 'noCoins', item, price: entry.price, coins: this.coins }];
    this.coins -= entry.price;
    if (item === 'hint') { st.hintsLeft += 1; st.hintsBought = (st.hintsBought ?? 0) + 1; }
    if (item === 'add') { st.addsLeft += 1; st.addsBought = (st.addsBought ?? 0) + 1; st.addsTotal = (st.addsTotal ?? 0) + 1; }
    if (item === 'heart') this.run.lives += 1;
    st.history.push({ type: 'buy', item, price: entry.price });
    st.coinUsed = true;
    this.save();
    return [{ type: 'buy', item, price: entry.price, coins: this.coins, addsLeft: st.addsLeft, hintsLeft: st.hintsLeft, lives: this.run.lives }];
  }

  // ---------- 必殺技(Coin) ----------
  /** 必殺技の一覧 [{ skill, price, can }]。can は Coin が足りて Stage 中のとき。 */
  skillItems() {
    const st = this.stage, p = this.cfg.skill[this.mode] ?? {}, out = [];
    if (!st || st.status !== 'play' || this.cfg.vsMode || this.cfg.dailyChallenge) return out;
    for (const [skill, price] of Object.entries(p)) out.push({ skill, price, can: this.coins >= price });
    return out;
  }
  /** 必殺技を構える。snipe は次の 2 タップ(位置は問わない Pair)、line は次のタップの行。Coin は決まった時点で払う。 */
  armSkill(skill) {
    const st = this.stage;
    const entry = this.skillItems().find((e) => e.skill === skill);
    if (!entry) return [{ type: 'noShop', item: skill }];
    if (!entry.can) return [{ type: 'noCoins', item: skill, price: entry.price, coins: this.coins }];
    st.selected = null;
    st.skill = { type: skill, price: entry.price };
    return [{ type: 'skillArmed', skill, price: entry.price }];
  }
  cancelSkill() {
    const st = this.stage;
    if (!st || !st.skill) return [];
    st.skill = null; st.selected = null;
    return [{ type: 'skillCancel' }];
  }
  /** 構えた必殺技でのタップ。tap() から呼ばれる。 */
  tapSkill(pos, now) {
    const st = this.stage, b = st.board, sk = st.skill;
    if (b[pos] === 0) return this.cancelSkill();                 // 空マスで取りやめ
    if (sk.type === 'line') {
      const r = rowOf(pos);
      const before = b.slice();
      const rowEnd = Math.min(b.length, (r + 1) * WIDTH);
      const removedDigits = new Set();
      const spMap = st.specials ?? {};
      let goldHits = 0, fuseHits = 0;
      for (let p = r * WIDTH; p < rowEnd; p++) {
        if (before[p] !== 0) removedDigits.add(before[p]);
        const sp = spMap[p];
        if (sp?.type === 'gold') goldHits += 1;
        if (sp?.type === 'fuse' && sp.left > 0) fuseHits += 1;
        before[p] = 0;
      }
      const after = collapseRows(before);
      const nextSpecialsRaw = {};
      for (const [k, sp] of Object.entries(spMap)) {
        const p = Number(k);
        if (rowOf(p) === r) continue;
        if (sp.type === 'fuse') {
          if (sp.left > 1) nextSpecialsRaw[p] = { type: 'fuse', left: sp.left - 1 };
        } else {
          nextSpecialsRaw[p] = sp;
        }
      }
      const mult = this.multiplier, feverMult = st.fever ? this.cfg.fever.pointMult : 1;
      const goldMult = goldHits > 0 ? Math.pow(this.cfg.special?.goldMult ?? 2, goldHits) : 1;
      const leftSet = new Set(numbers(after));
      const digitsCleared = [...removedDigits].filter((d) => !leftSet.has(d)).sort();
      const rowPoints = Math.round(this.cfg.score.rowClear * mult * feverMult * goldMult);
      const digitPoints = digitsCleared.length > 0
        ? Math.round((this.classic ? this.cfg.classic.digitClear : this.cfg.score.digitClear) * digitsCleared.length * mult * feverMult * goldMult)
        : 0;
      const fusePoints = fuseHits > 0 ? Math.round((this.cfg.special?.fuseBonus ?? 300) * fuseHits * mult * feverMult * goldMult) : 0;
      const goldCoins = goldHits > 0 && !this.cfg.vsMode ? (this.cfg.special?.goldCoins ?? 100) * goldHits : 0;
      const points = rowPoints + digitPoints + fusePoints;
      this.coins -= sk.price;
      if (goldCoins > 0) this.coins += goldCoins;
      st.coinUsed = true;
      st.skillUsed = true;
      st.skill = null; st.selected = null; st.hintPair = null; st.scope = null;
      st.lastRemoveAt = now; st.decayed = 0;
      st.stageScore += points; this.run.score += points;
      st.board = after;
      st.specials = shiftSpecials(nextSpecialsRaw, [r]);
      const otherDigitClearedBefore = st.firstDigitCleared !== null;
      if (digitsCleared.length && st.firstDigitCleared === null) st.firstDigitCleared = digitsCleared[0];
      const questUpdate = updateQuest(st.quest, { type: 'remove', chain: st.chain, chainBefore: st.chain, digitsCleared, path: null, otherDigitClearedBefore });
      st.history.push({ type: 'skill', skill: 'line', board: b, row: r, points, price: sk.price });
      const events = [{ type: 'skillLine', row: r, points, rowPoints, digitPoints, fusePoints, goldHits, goldCoins, fuseHits, digitsCleared, price: sk.price, coins: this.coins, boardBefore: before, board: after, mult, chain: st.chain, heat: this.heat }];
      if (questUpdate.changed) events.push(this.questEvent(questUpdate));
      events.push(...this.afterBoardChange(now));
      this.save();
      return events;
    }
    // snipe: 1 つ目を選び、2 つ目が Pair なら位置に関係なく消す(通常の消去と同じ得点と Chain)
    if (sk.first === undefined || sk.first === null) { sk.first = pos; st.selected = pos; return [{ type: 'select', pos }]; }
    if (sk.first === pos) { sk.first = null; st.selected = null; return [{ type: 'deselect', pos }]; }
    const i = Math.min(sk.first, pos), j = Math.max(sk.first, pos);
    if (!matches(b[i], b[j])) { const prev = sk.first; sk.first = pos; st.selected = pos; return [{ type: 'invalid', from: prev, to: pos }, { type: 'select', pos }]; }
    this.coins -= sk.price;
    st.coinUsed = true;
    st.skillUsed = true;
    const price = sk.price;
    st.skill = null;
    st.history.push({ type: 'skill', skill: 'snipe', price });
    const events = this.remove(i, j, now, { skill: 'snipe' });
    events.unshift({ type: 'skillSnipe', i, j, price, coins: this.coins });
    return events;
  }
  get stage() { return this.run?.stage ?? null; }
  get stageDef() { return this.run ? this.stages[this.run.stageIndex] : null; }
  maxChainSteps() {
    const c = this.cfg.chain;
    return Math.max(1, Math.ceil((c.max - 1) / c.step));
  }
  clampChain(v) {
    return Math.max(0, Math.min(this.maxChainSteps(), v));
  }
  clearAddMultFor(addsUsed) {
    const table = this.cfg.score.clearAddMult;
    if (!Array.isArray(table) || table.length === 0) return 1;
    return table[Math.min(Math.max(0, addsUsed), table.length - 1)] ?? 1;
  }
  multiplierFor(chain) {
    if (this.classic) return 1;
    const c = this.cfg.chain;
    return Math.min(c.max, 1 + c.step * chain);
  }
  get multiplier() { return this.multiplierFor(this.stage?.chain ?? 0); }
  get heat() {  // 0〜1。演出の熱さ(CLASSIC は常に 0)
    if (this.classic) return 0;
    const c = this.cfg.chain;
    return (this.multiplier - 1) / (c.max - 1);
  }
  get isStuck() { return !!this.stage && validPairs(this.stage.board).length === 0; }
  get inFever() { return !!this.stage?.fever; }
  /** いまの Hint の段階: 'hint' | 'flash' | 'scope'。CLASSIC は常に 'hint'。 */
  get hintTier() {
    if (this.classic) return 'hint';
    const h = this.cfg.hint, m = this.multiplier;
    if (this.inFever || m >= h.scopeFrom) return 'scope';
    if (m >= h.flashFrom) return 'flash';
    return 'hint';
  }
  feverRatio(now) {
    const f = this.stage?.fever;
    if (!f) return 0;
    return Math.max(0, Math.min(1, (f.until - now) / this.cfg.fever.durationMs));
  }
  /** Chain ゲージ(0〜1)。1 で満タン、0 で次の減少。Chain が無いときは 0、FEVER 中は 1。 */
  gaugeRatio(now) {
    const st = this.stage, c = this.cfg.chain;
    if (!st || st.chain <= 0 || st.lastRemoveAt === null) return 0;
    if (st.fever || this.classic) return 1;
    const t = now - st.lastRemoveAt;
    if (t < c.decayGraceMs) return 1 - t / c.decayGraceMs;
    return 1 - ((t - c.decayGraceMs) % c.decayStepMs) / c.decayStepMs;
  }
  worldOf(stageIndex) { return Math.floor(stageIndex / this.cfg.worldSize); }
  worldStart(stageIndex) { return this.worldOf(stageIndex) * this.cfg.worldSize; }
  get unlockedWorlds() { return this.worldOf(Math.min(this.progress.maxStage, this.stages.length - 1)) + 1; }
  get totalStars() { return Object.values(this.progress.stars).reduce((a, b) => a + b, 0); }
  get rankCounts() {
    const out = { S: 0, A: 0, B: 0, C: 0 };
    for (const r of Object.values(this.progress.ranks)) if (r in out) out[r] += 1;
    return out;
  }

  // ---------- Run と Stage ----------
  newRun(stageIndex = 0) {
    // 前の Run の GAMBIT(GLASS など)が cfg.lives.start に残らないよう、先に run を外してから初期ライフを読む
    this.run = null;
    this.run = { stageIndex, score: 0, lives: this.cfg.lives.start, stage: null, maxChain: 0, reviews: [], savedAdds: 0, investChain: 0, investAdds: 0, bonusAdds: 0, gambits: [], gambit: null, gambitOffer: null, gambitPending: false };
    this.progress.runs += 1;
    return this.startStage();
  }

  startStage(carry = null, now = Date.now(), { isRetry = false } = {}) {
    const def = this.stageDef;
    const attempt = this.progress.attempts[def.stage] ?? 0;
    const variant = def.boards[attempt % def.boards.length];
    // carry があれば前の Stage の Chain・FEVER を持ち越す(Board を全部消して続けるとき)。
    // World の最初の Stage では、前の World で残した Add の投資分(run.investChain)を開始 Chain に足す(Retry 時は再発火しない)
    const worldStart = !isRetry && this.run.stageIndex % this.cfg.worldSize === 0;
    const invest = worldStart ? (this.run.investChain ?? 0) : 0;
    const chain = this.clampChain(Math.max(carry ? carry.chain : 0, invest));
    if (worldStart) {
      // CLASSIC の投資は「次の World の各 Stage の Add +N」。World の最初に受け取り、World の間ずっと効く
      this.run.bonusAdds = this.classic ? (this.run.investAdds ?? 0) : 0;
      this.run.investChain = 0; this.run.investAdds = 0; this.run.savedAdds = 0;
      // HARD: 前の World の GAMBIT は外れ、新しい候補を出す
      if (this.hard) {
        this.run.gambit = null;
        this.run.gambits = [];
        this.run.gambitPending = true;
        this.run.gambitOffer = pickGambits((this.progress.runs ?? 0) * 131 + this.run.stageIndex * 7 + 1, this.cfg.hard.gambitOffer);
      }
      // ROGUE: 前の World の札を残したまま、まだ持っていない札から新しい 3 枚を提示(上限まで積み上げ)
      if (this.rogue) {
        const cap = this.baseCfg.rogue?.maxGambits ?? 4;
        const owned = this.run.gambits ?? [];
        if (owned.length < cap) {
          this.run.gambitPending = true;
          this.run.gambitOffer = pickGambits((this.progress.runs ?? 0) * 173 + this.run.stageIndex * 11 + 3, this.baseCfg.rogue?.gambitOffer ?? 3, owned);
        } else {
          this.run.gambitPending = false;
          this.run.gambitOffer = null;
        }
      }
    }
    let fever = null;
    if (carry && carry.fever) {
      if (carry.fever.remainMs !== undefined) {
        if (carry.fever.remainMs > 0) {
          fever = { until: now + carry.fever.remainMs, startedAt: now - (carry.fever.elapsedMs ?? 0) };
        }
      } else {
        fever = { until: carry.fever.until, startedAt: carry.fever.startedAt ?? now };
      }
    }
    const addsTotal = this.classic
      ? this.cfg.classic.addsPerStage + (this.run.bonusAdds ?? 0)
      : this.hard
        ? this.cfg.hard.addsPerStage
        : Math.max(0, def.adds + (this.cfg.bonusAddsDelta ?? 0));
    const board = variant.cells.slice();
    this.run.stage = {
      board,
      specials: placeSpecials(this.cfg, def.stage, board, { classic: this.classic }),
      addsLeft: addsTotal,
      addsTotal,
      addsUsed: 0,
      cellsAdded: 0,
      hintsLeft: this.cfg.hint.perStage,
      hintsUsed: 0,
      chain,
      stageScore: 0,
      selected: null,
      hintPair: null,        // HINT で示した Pair(消すまで残る)
      flashUntil: null,      // FLASH の終わる時刻
      scope: null,           // SCOPE: { tile, misses }
      lastRemoveAt: chain > 0 ? now : null,   // 前の消去の時刻(速さ Bonus と Chain ゲージ用)
      decayed: 0,            // 前の消去から Chain が減った回数
      fever,                 // FEVER 中なら { until, startedAt }
      pausedAt: null,        // ポーズ開始時刻(resume 時に経過時間だけ平行移動する)
      skillUsed: false,
      status: 'play',        // play | clear | failed | runOver | complete
      history: [],           // 感想戦用の手の記録(review.js が読む)
      maxChain: chain,       // この Stage の最高 Chain
      // この Stage のお題(CLASSIC は Chain と Hint なしを除外、Hint 0 の札では Hint なしを除外)
      quest: makeQuest(this.cfg, def.stage, variant.cells, { exclude: this.classic ? ['chain', 'noHint'] : this.cfg.hint.perStage === 0 ? ['noHint'] : [] }),
      firstDigitCleared: null,
    };
    this.save();
    const events = [{ type: 'stageStart', stage: def.stage, stageIndex: this.run.stageIndex, carried: !!carry, quest: this.run.stage.quest, invest, bonusAdds: worldStart ? (this.run.bonusAdds ?? 0) : 0, classic: this.classic, hard: this.hard, rogue: this.rogue }];
    const offer = this.pendingGambit;
    if (offer) events.push({ type: 'gambit', options: offer, owned: this.gambitList });
    return events;
  }

  /** ポーズ開始。resume 時に離れていた時間だけ時計を平行移動し、ゲージや FEVER を不正に増やさない。 */
  pause(now = Date.now()) {
    const st = this.stage;
    if (!st || st.status !== 'play') return;
    if (st.pausedAt === null || st.pausedAt === undefined) {
      st.pausedAt = now;
      this.save();
    }
  }

  /** 中断から戻ったとき。離れていた時間だけタイマーを平行移動する(FEVER 延長や FAST 抜け道を防ぐ)。 */
  resume(now = Date.now()) {
    const st = this.stage;
    if (!st || st.status !== 'play') return;
    if (st.pausedAt !== null && st.pausedAt !== undefined) {
      const delta = Math.max(0, now - st.pausedAt);
      if (st.fever) {
        st.fever.until += delta;
        if (st.fever.startedAt !== undefined) st.fever.startedAt += delta;
      }
      if (st.lastRemoveAt !== null) st.lastRemoveAt += delta;
      if (st.flashUntil !== null) st.flashUntil += delta;
      st.pausedAt = null;
    } else {
      // リロード復帰など pausedAt が無い場合: 離れていた間の Chain 減衰だけ防ぎ、FEVER は不正延長しない
      if (st.fever && st.fever.until <= now) {
        st.fever = null;
        st.chain = Math.floor(st.chain * this.cfg.fever.endChainRatio);
      }
      st.lastRemoveAt = st.chain > 0 ? now : null;
      st.decayed = 0;
      st.flashUntil = null;
    }
    this.save();
  }

  // ---------- 時間 ----------
  tick(now) {
    const st = this.stage, cfg = this.cfg;
    if (!st || st.status !== 'play') return [];
    const events = [];
    if (st.flashUntil !== null && now >= st.flashUntil) {
      st.flashUntil = null;
      events.push({ type: 'flashEnd' });
    }
    if (st.fever && now >= st.fever.until) {
      st.fever = null;
      st.chain = Math.floor(st.chain * cfg.fever.endChainRatio);
      st.lastRemoveAt = st.chain > 0 ? now : null;
      st.decayed = 0;
      events.push({ type: 'feverEnd', chain: st.chain, mult: this.multiplier });
    }
    if (!st.fever && !this.classic && st.chain > 0 && st.lastRemoveAt !== null) {
      const t = now - st.lastRemoveAt - cfg.chain.decayGraceMs;
      if (t > 0) {
        const steps = Math.floor(t / cfg.chain.decayStepMs) + 1 - st.decayed;
        if (steps > 0) {
          const before = st.chain;
          st.chain = Math.max(0, st.chain - steps);
          st.decayed += steps;
          events.push({ type: 'chainDecay', from: before, chain: st.chain, mult: this.multiplier, heat: this.heat });
          const qd = updateQuest(st.quest, { type: 'break' });
          if (qd.changed) events.push(this.questEvent(qd));
          if (st.chain === 0) {
            st.lastRemoveAt = null;
            if (st.scope) { st.scope = null; events.push({ type: 'scopeEnd', reason: 'decay' }); }
          }
        }
      }
    }
    if (events.length) this.save();
    return events;
  }

  // ---------- 操作 ----------
  tap(pos, now = Date.now()) {
    const st = this.stage;
    if (!st || st.status !== 'play') return [];
    const b = st.board;
    if (st.skill) return this.tapSkill(pos, now);
    if (b[pos] === 0) {
      if (st.selected === null) return [];
      const prev = st.selected; st.selected = null;
      return [{ type: 'deselect', pos: prev }];
    }
    if (st.selected === null) {
      st.selected = pos;
      return [{ type: 'select', pos }];
    }
    if (st.selected === pos) {
      st.selected = null;
      return [{ type: 'deselect', pos }];
    }
    const i = Math.min(st.selected, pos), j = Math.max(st.selected, pos);
    if (matches(b[i], b[j]) && connected(b, i, j)) return this.remove(i, j, now);
    // Pair にならない: 選択を移す(本家と同じ)
    const prev = st.selected; st.selected = pos;
    const events = [{ type: 'invalid', from: prev, to: pos }, { type: 'select', pos }];
    // SCOPE の光ったタイルを含む見当違いは Chain を削る
    if (st.scope && (st.scope.tile === i || st.scope.tile === j)) events.push(...this.scopeMiss());
    return events;
  }

  scopeMiss() {
    const st = this.stage, h = this.cfg.hint;
    st.scope.misses += 1;
    const before = st.chain;
    if (st.scope.misses === 1) {
      st.chain = Math.max(0, st.chain - h.scopeMissChain);
      const qb = updateQuest(st.quest, { type: 'break' });
      this.save();
      return [{ type: 'scopeMiss', misses: 1, from: before, chain: st.chain, mult: this.multiplier }, ...(qb.changed ? [this.questEvent(qb)] : [])];
    }
    st.chain = Math.floor(st.chain * h.scopeBreakRatio);
    st.scope = null;
    const qb = updateQuest(st.quest, { type: 'break' });
    this.save();
    return [{ type: 'scopeMiss', misses: 2, from: before, chain: st.chain, mult: this.multiplier }, { type: 'scopeEnd', reason: 'miss' }, ...(qb.changed ? [this.questEvent(qb)] : [])];
  }

  remove(i, j, now, { skill = null } = {}) {
    const st = this.stage, b = st.board, cfg = this.cfg;
    const before = removePair(i, j, b);
    const clearedRows = rows(before).map((r, k) => (r.every((c) => c === 0) ? k : -1)).filter((k) => k >= 0);
    const after = collapseRows(before);
    const events = [];

    // Hint の約束の確認(得点の前に Chain を調整する)
    const hinted = !!st.hintPair && st.hintPair[0] === i && st.hintPair[1] === j;     // HINT で示された Pair
    let scoped = false, scopeBroken = false;
    if (st.scope) {
      if (st.scope.tile === i || st.scope.tile === j) scoped = true;
      else { scopeBroken = true; st.chain = Math.floor(st.chain * cfg.hint.scopeBreakRatio); }
      st.scope = null;
    }
    st.hintPair = null;

    // 難しい道・速さの倍率
    const info = pathInfo(b, i, j);
    const diffFull = difficultyMult(cfg.difficulty, info);
    // SNIPER 札: 隣どうしの基礎倍率を下げる
    if (!this.classic && info?.kind === 'adjacent' && cfg.perks?.adjacentMult) {
      diffFull.mult = Math.round(diffFull.mult * cfg.perks.adjacentMult * 100) / 100;
    }
    // CLASSIC: 難しさの倍率は無く、横の隣どうし以外に小さな定額の加点
    const pathBonus = this.classic && info && info.kind !== 'adjacent' ? cfg.classic.pathBonus : 0;
    const diff = this.classic ? { mult: 1, labels: diffFull.labels } : diffFull;
    const elapsed = st.lastRemoveAt === null ? Infinity : now - st.lastRemoveAt;
    const speed = scoped || this.classic ? { tier: null, mult: 1 } : speedTier(cfg.speed, elapsed);   // SCOPE の補助を受けた Pair と CLASSIC に Speed は付かない
    st.lastRemoveAt = now;
    st.decayed = 0;

    // 特殊タイル(GOLD / 導火線)の判定と更新
    const spMap = st.specials ?? {};
    let goldHits = 0, fuseHits = 0;
    for (const p of [i, j]) {
      const sp = spMap[p];
      if (!sp) continue;
      if (sp.type === 'gold') goldHits += 1;
      if (sp.type === 'fuse' && sp.left > 0) fuseHits += 1;
    }
    // 残りの導火線を 1 手進め、0 になったら鎮火。行縮約に合わせて位置を詰める
    const nextSpecialsRaw = {};
    let fuseExpired = 0;
    for (const [k, sp] of Object.entries(spMap)) {
      const p = Number(k);
      if (p === i || p === j) continue;
      if (sp.type === 'fuse') {
        if (sp.left > 1) nextSpecialsRaw[p] = { type: 'fuse', left: sp.left - 1 };
        else fuseExpired += 1;
      } else {
        nextSpecialsRaw[p] = sp;
      }
    }
    st.specials = shiftSpecials(nextSpecialsRaw, clearedRows);

    // DIGIT CLEAR: この 1 手で Board から消え切った数字(残りが 0 になった数字)
    const left = new Set(numbers(after));
    const digitsCleared = [...new Set([b[i], b[j]])].filter((d) => !left.has(d)).sort();

    // Chain: 補助を受けた Pair(HINT / SCOPE)は増えない。それ以外は +1(+ GAMBIT パーク)。上限でクランプし無限 FEVER を防ぐ
    const assisted = hinted || scoped;
    const chainBefore = st.chain;
    if (!assisted) {
      let nextChain = st.chain + 1;
      if (clearedRows.length > 0 && cfg.perks?.lineExtraChain) nextChain += cfg.perks.lineExtraChain;
      if (digitsCleared.length > 0 && cfg.perks?.digitExtraChain) nextChain += cfg.perks.digitExtraChain;
      st.chain = this.clampChain(nextChain);
    }
    st.maxChain = Math.max(st.maxChain ?? 0, st.chain);
    this.run.maxChain = Math.max(this.run.maxChain ?? 0, st.chain);
    const mult = this.multiplier;
    // FEVER 中に消すと残り時間が延びる(全体の長さは maxTotalMs まで)
    let feverExtendMs = 0;
    if (st.fever) {
      const cap = (st.fever.startedAt ?? now) + cfg.fever.maxTotalMs;
      const addMs = cfg.fever.extendMs
        + (fuseHits > 0 ? (cfg.special?.fuseFeverExtendMs ?? 0) * fuseHits : 0)
        + (clearedRows.length > 0 ? (cfg.perks?.lineFeverExtendMs ?? 0) : 0)
        + (digitsCleared.length > 0 ? (cfg.perks?.digitFeverExtendMs ?? 0) : 0);
      const extended = Math.max(st.fever.until, Math.min(st.fever.until + addMs, cap));
      feverExtendMs = extended - st.fever.until;
      st.fever.until = extended;
    }
    const feverMult = st.fever ? cfg.fever.pointMult : 1;
    const hintedRatio = hinted ? cfg.score.hintedPairRatio : 1;
    const goldMult = goldHits > 0 ? Math.pow(cfg.special?.goldMult ?? 2, goldHits) : 1;
    const pairPoints = Math.round(cfg.score.pairBase * diff.mult * mult * speed.mult * feverMult * hintedRatio * goldMult) + pathBonus;
    const rowPoints = Math.round(cfg.score.rowClear * clearedRows.length * clearedRows.length * mult * feverMult * goldMult);
    const digitPoints = Math.round((this.classic ? cfg.classic.digitClear : cfg.score.digitClear) * digitsCleared.length * mult * feverMult * goldMult);
    const fusePoints = fuseHits > 0 ? Math.round((cfg.special?.fuseBonus ?? 300) * fuseHits * mult * feverMult * goldMult) : 0;
    const goldCoins = goldHits > 0 && !cfg.vsMode ? (cfg.special?.goldCoins ?? 100) * goldHits : 0;
    if (goldCoins > 0) this.coins += goldCoins;
    const points = pairPoints + rowPoints + digitPoints + fusePoints;
    st.stageScore += points;
    this.run.score += points;
    st.selected = null;
    st.board = after;
    st.history.push({ type: 'remove', board: b, i, j, points, chain: st.chain, chainBefore, mult, clearedRows, digitsCleared, hinted, scoped, specials: { ...spMap }, fever: !!st.fever });
    const otherDigitClearedBefore = st.firstDigitCleared !== null;
    if (digitsCleared.length && st.firstDigitCleared === null) st.firstDigitCleared = digitsCleared[0];
    let scopeBreakQuest = null;
    if (scopeBroken) {
      const qb = updateQuest(st.quest, { type: 'break' });
      if (qb.changed) scopeBreakQuest = this.questEvent(qb);
    }
    const questUpdate = updateQuest(st.quest, { type: 'remove', chain: st.chain, chainBefore, digitsCleared, path: info, otherDigitClearedBefore, scopeBroken });

    const labels = skill ? ['SNIPE SHOT'] : [...diff.labels];
    if (scoped) labels.push('SCOPE');
    if (hinted) labels.push('HINTED');
    events.push({
      type: 'remove', i, j, a: b[i], b: b[j], points, pairPoints, rowPoints, digitPoints, fusePoints, goldHits, goldMult, goldCoins, fuseHits, fuseExpired, digitsCleared,
      chain: st.chain, mult, heat: this.heat, clearedRows, boardBefore: before, board: after,
      path: info, diffMult: diff.mult, pathBonus, labels, speed: speed.tier, speedMult: speed.mult, elapsed, classic: this.classic,
      fever: !!st.fever, feverExtendMs, feverUntil: st.fever?.until ?? null, hinted, scoped, scopeBroken, skill,
    });
    if (scopeBroken) events.push({ type: 'scopeEnd', reason: 'ignored', chain: st.chain, mult: this.multiplier });
    if (scopeBreakQuest) events.push(scopeBreakQuest);
    if (questUpdate.changed) events.push(this.questEvent(questUpdate));
    // 倍率が上限に達したら FEVER 開始
    if (!this.classic && !st.fever && mult >= cfg.chain.max) {
      st.fever = { until: now + cfg.fever.durationMs, startedAt: now };
      events.push({ type: 'feverStart', until: st.fever.until, durationMs: cfg.fever.durationMs });
    }
    events.push(...this.afterBoardChange(now));
    this.save();
    return events;
  }

  // Board が変わった後の判定: Clear だけを見る。Dead End はプレイヤーが Add / Hint を押したときに分かる。
  // CLASSIC は Dead End をすぐ知らせ、Add も無ければその場で Stage 失敗(Heart は減らない)。
  afterBoardChange(now = Date.now()) {
    const st = this.stage;
    if (isCleared(st.board)) return this.stageClear(now);
    if (this.classic && validPairs(st.board).length === 0) {
      if (st.addsLeft > 0) return [{ type: 'deadEnd', addsLeft: st.addsLeft }];
      return this.stageFailed('deadEnd', this.cfg.classic.failKeepRatio);
    }
    return [];
  }

  useAdd(now = Date.now()) {
    const st = this.stage, cfg = this.cfg;
    if (!st || st.status !== 'play') return [];
    if (st.addsLeft <= 0) return this.giveUp();          // ボタンは GIVE UP になっている
    const stuck = this.isStuck;
    const oldLength = st.board.length;
    const restCount = numbers(st.board).length;
    const chainBefore = st.chain;
    const hadFever = !!st.fever;
    const rand = (cfg.vsMode || cfg.dailyChallenge) ? seededRand(st.board, (st.addsUsed ?? 0) + 1) : Math.random;
    const added = chooseAddition(st.board, { rand });
    const nextChain = this.clampChain(stuck ? Math.floor(st.chain * cfg.stuck.addKeepRatio) : 0);
    st.history.push({ type: 'add', board: st.board, stuckBefore: stuck, chainBefore, chainAfter: nextChain, multBefore: this.multiplierFor(chainBefore) });
    st.board = added.board;
    st.addsLeft -= 1;
    st.addsUsed += 1;
    st.cellsAdded = (st.cellsAdded ?? 0) + restCount;
    // Dead End からの Add は控えめ(Chain を一部残す)。Pair が残っていたのに押すと途切れる。FEVER 中の Add は FEVER を終了
    st.chain = nextChain;
    st.fever = null;
    st.selected = null; st.skill = null;
    st.hintPair = null; st.scope = null; st.flashUntil = null;
    st.lastRemoveAt = st.chain > 0 ? now : null;
    st.decayed = 0;
    const qa = updateQuest(st.quest, { type: 'break' });
    const addedFrom = added.board.length - restCount;
    const events = [];
    if (hadFever) events.push({ type: 'feverEnd', chain: st.chain, mult: this.multiplier, reason: 'add' });
    events.push({
      type: 'add', oldLength, addedFrom, newLength: st.board.length, addsLeft: st.addsLeft, board: st.board,
      arrangement: added.arrangement, solvable: added.checked && added.arrangement !== 'fallback',
      stuckBefore: stuck, chainBefore, chainAfter: st.chain,
      multBefore: this.multiplierFor(chainBefore), multAfter: this.multiplier,
    });
    if (qa.changed) events.push(this.questEvent(qa));
    events.push(...this.afterBoardChange(now));
    this.save();
    return events;
  }

  /** お題の進み具合のイベント。 */
  questEvent(u) {
    const q = this.stage.quest;
    return { type: 'quest', quest: q, done: u.done, failed: u.failed };
  }

  /** Hint の料金を払う。FEVER 中は時間、それ以外は使用回数。払えなければ false。 */
  payHint(now) {
    const st = this.stage, cfg = this.cfg;
    if (st.fever) { st.fever.until -= cfg.fever.hintTimeCostMs; st.hintsUsed += 1; return true; }
    if (st.hintsLeft <= 0) return false;
    st.hintsLeft -= 1; st.hintsUsed += 1;
    return true;
  }

  useHint(now = Date.now()) {
    const st = this.stage, cfg = this.cfg, h = cfg.hint;
    if (!st || st.status !== 'play') return [];
    const tier = this.hintTier;
    const pairs = validPairs(st.board);
    st.selected = null; st.skill = null;

    if (pairs.length === 0 && this.classic) {
      // CLASSIC: Dead End は知らせてあるので、罰も使用回数の消費も無い
      return [{ type: 'noHint', penalty: 0, addsLeft: st.addsLeft, blind: false, tier, from: st.chain, chain: st.chain, mult: 1, hintsLeft: st.hintsLeft }];
    }
    if (pairs.length === 0) {
      // Dead End なのに押した
      if (st.addsLeft <= 0) {
        // Add も無い: Stage 得点を全部失い、さらに減点して失敗
        const extra = Math.max(0, Math.min(this.run.score - st.stageScore, cfg.score.blindHintPenalty));
        this.run.score -= extra;
        const events = [{ type: 'noHint', penalty: st.stageScore + extra, addsLeft: 0, blind: true, tier }];
        events.push(...this.stageFailed('blindHint', 0));
        this.save();
        return events;
      }
      if (!this.payHint(now)) return [{ type: 'noHints', tier }];
      const before = st.chain;
      st.history.push({ type: 'hint', board: st.board.slice(), tier, stuck: true, chain: before });
      st.chain = Math.floor(st.chain * h.stuckKeepRatio);
      if (st.chain === 0) st.lastRemoveAt = null;
      st.scope = null; st.hintPair = null;
      const penalty = Math.min(st.stageScore, cfg.score.hintWhenStuck);
      st.stageScore -= penalty; this.run.score -= penalty;
      const qh = updateQuest(st.quest, { type: 'hint' });
      const qb = updateQuest(st.quest, { type: 'break' });
      const feverEndEvs = st.fever && st.fever.until <= now ? this.tick(now) : [];
      this.save();
      return [
        { type: 'noHint', penalty, addsLeft: st.addsLeft, blind: false, tier, from: before, chain: st.chain, mult: this.multiplier, hintsLeft: st.hintsLeft },
        ...(qh.changed ? [this.questEvent(qh)] : []),
        ...(qb.changed ? [this.questEvent(qb)] : []),
        ...feverEndEvs,
      ];
    }

    // すでに HINT / SCOPE が表示中なら無駄に再消費せずそのまま再通知
    if (tier === 'hint' && st.hintPair && pairs.some(([a, b]) => a === st.hintPair[0] && b === st.hintPair[1])) {
      return [{ type: 'hint', tier, pair: st.hintPair, hintsLeft: st.hintsLeft }];
    }
    if (tier === 'scope' && st.scope && st.board[st.scope.tile] !== 0) {
      return [{ type: 'scope', tier, tile: st.scope.tile, remaining: pairs.length, hintsLeft: st.hintsLeft, fever: !!st.fever }];
    }

    if (!this.payHint(now)) return [{ type: 'noHints', tier }];
    const feverEndEvs = st.fever && st.fever.until <= now ? this.tick(now) : [];
    st.history.push({ type: 'hint', board: st.board.slice(), tier, stuck: false, chain: st.chain });
    const qh = updateQuest(st.quest, { type: 'hint' });
    const questEvents = qh.changed ? [this.questEvent(qh)] : [];
    if (tier === 'hint') {
      st.hintPair = pairs[Math.floor(Math.random() * pairs.length)];
      this.save();
      return [{ type: 'hint', tier, pair: st.hintPair, hintsLeft: st.hintsLeft }, ...questEvents, ...feverEndEvs];
    }
    if (tier === 'flash') {
      st.flashUntil = now + h.flashMs;
      // ゲージを半分に: 猶予の半分が過ぎたことにする
      if (st.chain > 0) { st.lastRemoveAt = now - cfg.chain.decayGraceMs * (1 - h.flashGaugeRatio); st.decayed = 0; }
      this.save();
      return [{ type: 'flash', tier, pairs, until: st.flashUntil, hintsLeft: st.hintsLeft }, ...questEvents, ...feverEndEvs];
    }
    // scope: 相手のいるタイルを 1 枚。相手が少ないタイルを選ぶ(探しがいがある)
    const count = new Map();
    for (const [a, c] of pairs) { count.set(a, (count.get(a) ?? 0) + 1); count.set(c, (count.get(c) ?? 0) + 1); }
    const tiles = [...count.entries()].sort((x, y) => x[1] - y[1]);
    const tile = tiles[Math.floor(Math.random() * Math.min(3, tiles.length))][0];
    st.scope = { tile, misses: 0 };
    this.save();
    return [{ type: 'scope', tier, tile, remaining: pairs.length, hintsLeft: st.hintsLeft, fever: !!st.fever }, ...questEvents, ...feverEndEvs];
  }

  // GIVE UP = 分かったうえでの失敗。Stage 得点の半分は残る
  giveUp() {
    const st = this.stage;
    if (!st || st.status !== 'play') return [];
    const events = this.stageFailed('giveUp', this.cfg.score.giveUpKeepRatio);
    this.save();
    return events;
  }

  // ---------- 結果 ----------
  rankFor(stageScore, addedCells = 0) {
    const r = this.cfg.rank, def = this.stageDef;
    const perCell = this.classic ? this.cfg.classic.rankPerCell : r.perCell;
    const totalCells = Math.max(1, def.cellsCount + addedCells);
    const ratio = stageScore / (totalCells * perCell);
    return ratio >= r.S ? 'S' : ratio >= r.A ? 'A' : ratio >= r.B ? 'B' : 'C';
  }

  stageClear(now = Date.now()) {
    const st = this.stage, def = this.stageDef, cfg = this.cfg;
    const playScore = st.stageScore;
    // Perfect: Add なし・必殺技なしで Clear。CLASSIC は Hint も使わないこと
    const perfect = st.addsUsed === 0 && !st.skillUsed && (!this.classic || st.hintsUsed === 0);
    const stars = perfect ? 3 : st.addsUsed <= 1 ? 2 : 1;
    // Add なし/少 Add のクリアボーナス倍率(プラスの報酬: 0 回で ×3.0、1 回で ×1.5、2 回以上は ×1.0)
    const addClearMult = this.clearAddMultFor(st.addsUsed);
    const addClearBonus = Math.round(playScore * (addClearMult - 1));
    const clearBonus = cfg.score.stageClear;
    const perfectBonus = perfect ? cfg.score.perfect : 0;
    // 温存: 買った分は数えない
    const addsSaved = Math.max(0, st.addsLeft - (st.addsBought ?? 0));
    const hintsSaved = Math.max(0, st.hintsLeft - (st.hintsBought ?? 0));
    const savedBonus = addsSaved * cfg.score.addSaved;
    const hintBonus = hintsSaved * cfg.score.hintSaved;
    // お題: noHint は Clear で達成が決まる
    updateQuest(st.quest, { type: 'clear' });
    const questBonus = st.quest && st.quest.done ? cfg.quest.bonus : 0;
    if (st.quest && st.quest.done) this.progress.quests = { ...(this.progress.quests ?? {}), [def.stage]: true };
    // 温存の投資: この World で残した Add を数え、World の終わりで次の World の開始 Chain と Heart に変える
    this.run.savedAdds = (this.run.savedAdds ?? 0) + addsSaved;
    const worldEnd = (this.run.stageIndex + 1) % cfg.worldSize === 0;
    let investChain = 0, investHearts = 0, investAdds = 0;
    if (worldEnd && this.classic) {
      investAdds = Math.min(cfg.classic.investAddsCap, Math.floor(this.run.savedAdds / cfg.classic.investAddsPer));
      this.run.investAdds = investAdds;
    } else if (worldEnd) {
      investChain = Math.min(cfg.invest.chainCap, this.run.savedAdds * cfg.invest.chainPerAdd);
      investHearts = Math.floor(this.run.savedAdds / cfg.invest.addsPerHeart);
      this.run.investChain = investChain;
    }
    const room = this.classic ? 0 : cfg.lives.max - this.run.lives;
    const perfectGain = Math.min(room, perfect ? cfg.lives.perfectRecover : 0);
    investHearts = Math.min(room - perfectGain, investHearts);
    const lifeGain = perfectGain + investHearts;
    this.run.lives += lifeGain;
    const bonusTotal = addClearBonus + clearBonus + perfectBonus + savedBonus + hintBonus + questBonus;
    this.run.score += bonusTotal;
    st.stageScore += bonusTotal;
    // FEVER は演出・結果画面の待機中に減らないよう残り時間を凍結して持ち越す
    if (st.fever) {
      st.fever = {
        ...st.fever,
        remainMs: Math.max(0, st.fever.until - now),
        elapsedMs: Math.max(0, now - (st.fever.startedAt ?? now)),
      };
    }
    st.scope = null; st.flashUntil = null;
    st.status = 'clear';
    const rank = this.rankFor(st.stageScore, st.cellsAdded ?? 0);

    this.pushReview(def.stage, true);
    if (!st.skillUsed) {
      this.progress.stars[def.stage] = Math.max(this.progress.stars[def.stage] ?? 0, stars);
      const prevRank = this.progress.ranks[def.stage];
      if (!prevRank || rankIndex(rank) > rankIndex(prevRank)) this.progress.ranks[def.stage] = rank;
    }
    this.progress.maxStage = Math.max(this.progress.maxStage, this.run.stageIndex + 1);
    this.progress.bestScore = Math.max(this.progress.bestScore, this.run.score);
    const prevBest = this.progress.stageBest?.[def.stage] ?? 0;
    const stageBestUpdated = !st.coinUsed && st.stageScore > prevBest;
    if (!this.progress.stageBest) this.progress.stageBest = {};
    if (stageBestUpdated) this.progress.stageBest[def.stage] = st.stageScore;
    const coinMult = this.hard ? cfg.hard.coinMult : this.rogue ? (cfg.rogue?.coinMult ?? 1) : 1;
    const coinsGained = Math.floor(st.stageScore * coinMult);
    this.coins += coinsGained;
    this.save();
    return [{
      type: 'stageClear', stage: def.stage, stars, rank, perfect, addClearMult, addClearBonus, clearBonus, perfectBonus, savedBonus, hintBonus, lifeGain,
      stageBest: stageBestUpdated ? st.stageScore : prevBest, stageBestUpdated, prevBest, coinsGained, coinMult, coins: this.coins, coinUsed: !!st.coinUsed,
      stageScore: st.stageScore, playScore, score: this.run.score,
      addsUsed: st.addsUsed, addsLeft: st.addsLeft, hintsLeft: st.hintsLeft, addsSaved, hintsSaved,
      isLast: this.run.stageIndex + 1 >= this.stages.length,
      worldEnd,
      chain: st.chain, mult: this.multiplier, fever: !!st.fever,
      maxMult: this.multiplierFor(st.maxChain ?? 0), runMaxMult: this.multiplierFor(this.run.maxChain ?? 0),
      quest: st.quest, questBonus, savedAdds: this.run.savedAdds, investChain, investHearts, investAdds, classic: this.classic,
      hard: this.hard, rogue: this.rogue, gambit: this.gambit, gambits: this.gambitList,
    }];
  }

  /** 感想戦のために Stage の記録を Run に残す(直近 6 Stage まで)。 */
  pushReview(stage, cleared) {
    const st = this.stage;
    if (!this.run.reviews) this.run.reviews = [];
    this.run.reviews.push({ stage, cleared, history: st.history, stageScore: st.stageScore, maxChain: st.maxChain ?? 0, gambits: [...(this.run.gambits ?? [])], hard: this.hard });
    if (this.run.reviews.length > 6) this.run.reviews.shift();
  }

  nextStage(now = Date.now()) {
    if (!this.run || this.stage.status !== 'clear') return [];
    if (this.run.stageIndex + 1 >= this.stages.length) {
      this.stage.status = 'complete';
      this.save();
      return [{ type: 'complete', score: this.run.score, best: this.progress.bestScore }];
    }
    const carry = { chain: this.stage.chain, fever: this.stage.fever };
    this.run.stageIndex += 1;
    return this.startStage(carry, now);
  }

  /** 失敗。keepRatio は Stage 得点のうち残す割合(GIVE UP なら半分、気づかずの Hint なら 0)。 */
  stageFailed(reason, keepRatio = 0) {
    const st = this.stage, def = this.stageDef;
    this.pushReview(def.stage, false);
    if (!this.classic) this.run.lives -= 1;          // CLASSIC に Heart は無い(Run は終わらない)
    const kept = Math.floor(st.stageScore * keepRatio);
    const lost = st.stageScore - kept;
    this.run.score -= lost;
    this.progress.attempts[def.stage] = (this.progress.attempts[def.stage] ?? 0) + 1;
    st.stageScore = 0;
    st.fever = null; st.scope = null; st.flashUntil = null;
    if (!this.classic && this.run.lives <= 0) {
      st.status = 'runOver';
      this.progress.bestScore = Math.max(this.progress.bestScore, this.run.score);
      this.save();
      return [{ type: 'runOver', reason, score: this.run.score, best: this.progress.bestScore, lost, kept,
                resumeStage: this.worldStart(this.run.stageIndex), stage: def.stage, runMaxMult: this.multiplierFor(this.run.maxChain ?? 0) }];
    }
    st.status = 'failed';
    this.save();
    return [{ type: 'stageFailed', reason, lives: this.run.lives, lost, kept, stage: def.stage, maxMult: this.multiplierFor(st.maxChain ?? 0), classic: this.classic }];
  }

  retryStage(now = Date.now()) {
    if (!this.run || this.stage.status !== 'failed') return [];
    return this.startStage(null, now, { isRetry: true });
  }

  // Run 終了後: 今の World のはじめから新しい Run
  restartFromWorld() {
    const idx = this.run ? this.worldStart(this.run.stageIndex) : 0;
    return this.newRun(idx);
  }

  abandonRun() {
    this.run = null;
    this.save();
  }
}
