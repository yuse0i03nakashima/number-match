// 感想戦。1 ステージの手の記録(game.js の history)を読み、各手を評価する。

import { validPairs, removePair, collapseRows, rows, numbers, rowOf } from './rules.js';
import { pathInfo, difficultyMult } from './scoring.js';
import { solve } from './solver.js';

const LABEL_JA = {
  VERTICAL: '縦消し',
  WRAP: '行またぎ',
  DIAGONAL: '斜め消し',
  'DIAGONAL SNIPE': '離れた斜め消し',
  'LONG SHOT': '長距離ペア',
  OPENED: '離れたペア',
};

/** 1 手の得点の見積もり(Speed を除く)。GAMBIT・特殊タイル・FEVER・行消し・DIGIT CLEAR を含める。 */
export function estimatePoints(cfg, board, i, j, chainAfter, { classic = false, specials = null, fever = false } = {}) {
  const cap = Math.max(1, Math.ceil((cfg.chain.max - 1) / cfg.chain.step));
  const clamped = Math.min(cap, chainAfter);
  const mult = classic ? 1 : Math.min(cfg.chain.max, 1 + cfg.chain.step * clamped);
  const info = pathInfo(board, i, j);
  const diffFull = difficultyMult(cfg.difficulty, info);
  if (!classic && info?.kind === 'adjacent' && cfg.perks?.adjacentMult) {
    diffFull.mult = Math.round(diffFull.mult * cfg.perks.adjacentMult * 100) / 100;
  }
  const pathBonus = classic && info && info.kind !== 'adjacent' ? cfg.classic.pathBonus : 0;
  const diff = classic ? { mult: 1, labels: diffFull.labels } : diffFull;
  const before = removePair(i, j, board);
  const clearedRows = rows(before).filter((r) => r.every((c) => c === 0)).length;
  const after = collapseRows(before);
  const left = new Set(numbers(after));
  const digits = [...new Set([board[i], board[j]])].filter((d) => !left.has(d)).length;
  const feverMult = !classic && fever ? cfg.fever.pointMult : 1;
  let goldHits = 0, fuseHits = 0;
  if (specials) {
    for (const p of [i, j]) {
      if (specials[p]?.type === 'gold') goldHits += 1;
      if (specials[p]?.type === 'fuse' && specials[p].left > 0) fuseHits += 1;
    }
  }
  const goldMult = goldHits > 0 ? Math.pow(cfg.special?.goldMult ?? 2, goldHits) : 1;
  const pair = Math.round(cfg.score.pairBase * diff.mult * mult * feverMult * goldMult) + pathBonus;
  const row = Math.round(cfg.score.rowClear * clearedRows * clearedRows * mult * feverMult * goldMult);
  const digit = Math.round((classic ? cfg.classic.digitClear : cfg.score.digitClear) * digits * mult * feverMult * goldMult);
  const fuse = fuseHits > 0 ? Math.round((cfg.special?.fuseBonus ?? 300) * fuseHits * mult * feverMult * goldMult) : 0;
  return { total: pair + row + digit + fuse, pair, row, digit, fuse, clearedRows, digits, goldHits, fuseHits, after, labels: diff.labels };
}

/**
 * ある局面で取れる手を全部評価し、全消しを保つ手の中で得点最大のものを返す。
 */
export function bestMove(cfg, board, chainBefore, budget = 1200, { classic = false, specials = null, fever = false } = {}) {
  const options = validPairs(board).map(([i, j]) => {
    const est = estimatePoints(cfg, board, i, j, chainBefore + 1, { classic, specials, fever });
    const solvable = est.after.every((c) => c === 0) || solve(est.after, budget) !== null;
    return { i, j, points: est.total, est, solvable };
  });
  const alive = options.filter((o) => o.solvable);
  const pool = alive.length ? alive : options;
  const best = pool.reduce((b, o) => (b === null || o.points > b.points ? o : b), null);
  return { best, options, anySolvable: alive.length > 0 };
}

function posHint(board, i, j) {
  const r1 = rowOf(i) + 1, r2 = rowOf(j) + 1;
  const loc = r1 === r2 ? `${r1}行目の` : `${r1}行目と${r2}行目の`;
  return `${loc} ${board[i]} と ${board[j]}`;
}

/** 1 ステージの記録を評価する。history は game.js が積んだ配列。 */
export function analyzeStage(cfg, history, { budget = 1200, classic = false } = {}) {
  const moves = [];
  let missed = 0, blunders = 0, bestCount = 0, maxChain = 0;
  for (const [k, h] of history.entries()) {
    if (h.type === 'remove') {
      maxChain = Math.max(maxChain, h.chain);
      const { best, options, anySolvable } = bestMove(cfg, h.board, h.chainBefore, budget, { classic, specials: h.specials ?? null, fever: !!h.fever });
      const mine = options.find((o) => o.i === h.i && o.j === h.j) ?? null;
      let verdict = 'good', text = '';
      if (mine && !mine.solvable && anySolvable) {
        verdict = 'blunder'; blunders += 1;
        text = `この手で ADD なしの全消しができなくなりました。${best ? `${posHint(h.board, best.i, best.j)} なら続けられました` : ''}`;
      } else if (best && mine && best.points >= mine.points + 100 && best.points >= mine.points * 1.5) {
        verdict = 'missed'; missed += best.points - mine.points;
        const why = best.est.clearedRows
          ? '行消し'
          : best.est.digits
            ? '数字全消し'
            : best.est.goldHits
              ? 'GOLD マス'
              : best.est.fuseHits
                ? 'ターゲット達成'
                : (LABEL_JA[best.est.labels[0]] ?? '高倍率ペア');
        text = `${posHint(h.board, best.i, best.j)} なら +${best.points}（${why}）。選んだ手は +${mine.points} でした`;
      } else if (best && mine && mine.i === best.i && mine.j === best.j) {
        verdict = 'best'; bestCount += 1;
        text = h.clearedRows?.length ? '行消しを含む最善手です' : '得点が最大の最善手です';
      } else {
        text = mine ? `+${mine.points}。全消しルートを維持しています` : '';
      }
      moves.push({ index: k, type: 'remove', verdict, text, board: h.board, i: h.i, j: h.j, points: h.points, chain: h.chain, mult: h.mult,
        best: best && !(mine && mine.i === best.i && mine.j === best.j) ? { i: best.i, j: best.j, points: best.points } : null });
    } else if (h.type === 'add') {
      const verdict = h.stuckBefore ? 'good' : 'blunder';
      if (!h.stuckBefore) blunders += 1;
      const text = classic
        ? (h.stuckBefore ? '手詰まりからの ADD です' : `消せるペアが ${validPairs(h.board).length} 組残っている状態で ADD しました`)
        : (h.stuckBefore ? '手詰まりからの ADD です（チェーンは半分残りました）' : `消せるペアが ${validPairs(h.board).length} 組残っていたためチェーン ×${h.multBefore.toFixed(1)} が途切れました`);
      moves.push({ index: k, type: 'add', verdict, board: h.board, points: 0, chain: h.chainAfter, mult: 0, text });
    } else if (h.type === 'hint') {
      const text = h.stuck
        ? (classic ? `${h.tier.toUpperCase()} を押しましたが消せるペアはありませんでした` : `${h.tier.toUpperCase()} を押しましたが消せるペアがありませんでした（チェーン半分、−${cfg.score.hintWhenStuck}）`)
        : `${h.tier.toUpperCase()} を使用しました`;
      moves.push({ index: k, type: 'hint', verdict: h.stuck ? 'blunder' : 'note', board: h.board, points: 0, chain: h.chain, mult: 0, text });
      if (h.stuck) blunders += 1;
    }
  }
  const removes = moves.filter((m) => m.type === 'remove').length;
  return {
    moves,
    summary: {
      removes, bestCount, blunders, missed,
      maxChain, maxMult: classic ? 1 : Math.min(cfg.chain.max, 1 + cfg.chain.step * maxChain),
      rowsCleared: history.filter((h) => h.type === 'remove').reduce((a, h) => a + (h.clearedRows?.length ?? 0), 0),
      digitClears: history.filter((h) => h.type === 'remove').reduce((a, h) => a + (h.digitsCleared?.length ?? 0), 0),
    },
  };
}
