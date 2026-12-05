// クエスト(お題)。ステージごとに 1 つ出し、達成するとボーナス。
//
// 種類:
//   digitFirst … 「X を最初に全部消す」。最初に盤面から消え切る数字が X であること。
//   chain      … 「チェーンを途切れさせずに N 回消す」。ADD・ゲージの減り・SCOPE の失敗で数え直し。
//   diagonal   … 「斜めで N 回消す」。初期盤面に斜めのペアが N 組以上あるときだけ出す。
//   noHint     … 「ヒントを使わずにクリア」。

import { validPairs, numbers } from './rules.js';
import { pathInfo } from './scoring.js';
import { solve } from './solver.js';

const ORDER = ['digitFirst', 'chain', 'diagonal', 'noHint'];

/** ステージ番号と盤面からクエストを 1 つ決める。 */
export function makeQuest(cfg, stage, board, { budget = 1500, exclude = [] } = {}) {
  const start = (stage * 7) % ORDER.length;
  for (let k = 0; k < ORDER.length; k++) {
    const type = ORDER[(start + k) % ORDER.length];
    if (exclude.includes(type)) continue;
    const q = tryQuest(cfg, type, stage, board, budget);
    if (q) return q;
  }
  if (!exclude.includes('noHint')) {
    return { type: 'noHint', target: 1, progress: 0, done: false, text: 'ヒントを使わずにクリア' };
  }
  // CLASSIC 等で noHint も除外されている場合のフォールバック: 斜め 1 回が取れればそれ、無ければ null
  const diagCount = validPairs(board).filter(([i, j]) => pathInfo(board, i, j)?.kind === 'diagonal').length;
  if (!exclude.includes('diagonal') && diagCount >= 1) {
    return { type: 'diagonal', target: 1, progress: 0, done: false, text: '斜めで 1 回消す' };
  }
  return null;
}

function tryQuest(cfg, type, stage, board, budget) {
  const q = cfg.quest;
  if (type === 'digitFirst') {
    const count = {};
    for (const n of numbers(board)) count[n] = (count[n] ?? 0) + 1;
    const digits = Object.keys(count).map(Number).filter((d) => count[d] >= 2).sort((a, b) => a - b);
    if (!digits.length) return null;
    const pick = digits[(stage * 3) % digits.length];
    const allow = (b, i, j, after) => {
      const left = new Set(numbers(after));
      if (!left.has(pick)) return true;
      return [b[i], b[j]].every((d) => d === pick || left.has(d));
    };
    if (!solve(board, budget, allow)) return null;
    return { type, digit: pick, target: 1, progress: 0, done: false, text: `${pick} を最初に全部消す` };
  }
  if (type === 'chain') {
    const pairs = Math.floor(numbers(board).length / 2);
    const target = Math.min(q.chainTarget, pairs);
    return { type, target, progress: 0, done: false, text: `チェーンを途切れさせず ${target} 回消す` };
  }
  if (type === 'diagonal') {
    const diag = validPairs(board).filter(([i, j]) => pathInfo(board, i, j)?.kind === 'diagonal').length;
    if (diag < q.diagonalTarget) return null;
    return { type, target: q.diagonalTarget, progress: 0, done: false, text: `斜めで ${q.diagonalTarget} 回消す` };
  }
  if (type === 'noHint') return { type, target: 1, progress: 0, done: false, text: 'ヒントを使わずにクリア' };
  return null;
}

/**
 * 1 手のあとにクエストの進み具合を更新する。返り値: { changed, done, failed }。
 */
export function updateQuest(quest, ev) {
  if (!quest || quest.done || quest.failed) return { changed: false, done: false, failed: false };
  let changed = false;
  if (quest.type === 'digitFirst' && ev.type === 'remove' && ev.digitsCleared?.length) {
    if (ev.digitsCleared.includes(quest.digit) && !ev.otherDigitClearedBefore) { quest.progress = 1; quest.done = true; changed = true; }
    else { quest.failed = true; changed = true; }
  }
  if (quest.type === 'chain' && ev.type === 'remove' && ev.chain > ev.chainBefore && !ev.scopeBroken) {
    quest.progress += 1; changed = true;
    if (quest.progress >= quest.target) quest.done = true;
  }
  if (quest.type === 'chain' && ev.type === 'break' && quest.progress > 0) { quest.progress = 0; changed = true; }
  if (quest.type === 'diagonal' && ev.type === 'remove' && ev.path?.kind === 'diagonal') {
    quest.progress += 1; changed = true;
    if (quest.progress >= quest.target) quest.done = true;
  }
  if (quest.type === 'noHint' && ev.type === 'hint') { quest.failed = true; changed = true; }
  if (quest.type === 'noHint' && ev.type === 'clear' && !quest.failed) { quest.progress = 1; quest.done = true; changed = true; }
  return { changed, done: quest.done, failed: !!quest.failed };
}
