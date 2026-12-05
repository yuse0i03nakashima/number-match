// GAMBIT: ワールド開始時に 3 枚から 1 枚選ぶカード。メリット(up)とデメリット(down)が対になっている。
// HARD ではワールドごとに 1 枚入れ替え、ROGUE ではワールドを越えるたびに積み上げてシナジーを組める。
export const GAMBITS = [
  { id: 'blaze', name: 'BLAZE', up: 'FEVER の持続時間 2 倍', down: 'ヒントなし',
    patch: (c) => ({ fever: { durationMs: c.fever.durationMs * 2, maxTotalMs: c.fever.maxTotalMs * 2 }, hint: { perStage: 0 } }) },
  { id: 'reserve', name: 'RESERVE', up: '各ステージの ADD +2', down: '獲得コイン半分',
    patch: (c) => ({ hard: { addsPerStage: c.hard.addsPerStage + 2, coinMult: c.hard.coinMult * 0.5 }, rogue: { coinMult: c.rogue.coinMult * 0.5 }, bonusAddsDelta: (c.bonusAddsDelta ?? 0) + 2 }) },
  { id: 'slant', name: 'SLANT', up: '斜め消しの倍率 2 倍', down: '縦・行またぎの倍率なし',
    patch: (c) => ({ difficulty: { diagonal: Math.round(c.difficulty.diagonal * 2 * 100) / 100, diagonalGapPerCell: c.difficulty.diagonalGapPerCell + 0.5, vertical: 1.0, wrap: 1.0 } }) },
  { id: 'overdrive', name: 'OVERDRIVE', up: '1 手でチェーン +2', down: 'チェーンの減りが 2 倍速い',
    patch: (c) => ({ chain: { step: c.chain.step * 2, decayGraceMs: Math.max(1200, Math.round(c.chain.decayGraceMs / 2)), decayStepMs: Math.max(600, Math.round(c.chain.decayStepMs / 2)) } }) },
  { id: 'glass', name: 'GLASS', up: '獲得コイン 2 倍', down: 'ライフ上限 1',
    patch: (c) => ({ lives: { start: 1, max: 1 }, hard: { coinMult: c.hard.coinMult * 2 }, rogue: { coinMult: c.rogue.coinMult * 2 } }) },
  { id: 'blind', name: 'BLIND', up: '獲得スコア 1.5 倍', down: 'ヒントなし',
    patch: (c) => ({ hint: { perStage: 0 }, pointScale: (c.pointScale ?? 1) * 1.5 }) },
  { id: 'rush', name: 'RUSH', up: 'FAST ×2.5・QUICK ×1.5', down: 'チェーン猶予が半分',
    patch: (c) => ({ speed: { fastMult: 2.5, quickMult: 1.5 }, chain: { decayGraceMs: Math.max(1200, Math.round(c.chain.decayGraceMs / 2)) } }) },
  { id: 'breaker', name: 'BREAKER', up: '行消しスコア 3 倍', down: 'ペアの基礎点が半分',
    patch: (c) => ({ score: { rowClear: c.score.rowClear * 3, pairBase: Math.max(1, Math.round(c.score.pairBase / 2)) } }) },
  { id: 'ignite', name: 'IGNITE', up: '行消しで FEVER +2 秒・チェーン +1', down: '各ステージの ADD −1',
    patch: (c) => ({ perks: { lineFeverExtendMs: (c.perks?.lineFeverExtendMs ?? 0) + 2000, lineExtraChain: (c.perks?.lineExtraChain ?? 0) + 1 }, hard: { addsPerStage: Math.max(0, c.hard.addsPerStage - 1) }, bonusAddsDelta: (c.bonusAddsDelta ?? 0) - 1 }) },
  { id: 'midas', name: 'MIDAS', up: 'GOLD マス 2 倍・獲得コイン 1.5 倍', down: 'チェーン猶予 0.7 倍',
    patch: (c) => ({ special: { goldCount: c.special.goldCount * 2, goldCoins: Math.round(c.special.goldCoins * 1.5) }, hard: { coinMult: c.hard.coinMult * 1.5 }, rogue: { coinMult: c.rogue.coinMult * 1.5 }, chain: { decayGraceMs: Math.max(1200, Math.round(c.chain.decayGraceMs * 0.7)) } }) },
  { id: 'sniper', name: 'SNIPER', up: '離れたペアの倍率大幅アップ', down: '隣同士のスコア 0.6 倍',
    patch: (c) => ({ difficulty: { gapPerCell: c.difficulty.gapPerCell + 0.5, diagonalGapPerCell: c.difficulty.diagonalGapPerCell + 0.5 }, perks: { adjacentMult: 0.6 } }) },
  { id: 'drain', name: 'DRAIN', up: '数字全消しでチェーン +2・FEVER +2 秒', down: 'ヒント −1（最低 0）',
    patch: (c) => ({ perks: { digitExtraChain: (c.perks?.digitExtraChain ?? 0) + 2, digitFeverExtendMs: (c.perks?.digitFeverExtendMs ?? 0) + 2000 }, hint: { perStage: Math.max(0, c.hint.perStage - 1) } }) },
];

/** 設定の深い併合。patch にある値だけを置き換え、無い値は base のまま(関数や配列はそのまま写す)。 */
export function mergeCfg(base, patch) {
  const out = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    const plain = v && typeof v === 'object' && !Array.isArray(v);
    out[k] = plain && base[k] && typeof base[k] === 'object' ? mergeCfg(base[k], v) : v;
  }
  return out;
}

/** 複数枚の GAMBIT を重ねた設定を組み立てる。hard = true のときは hard.rules と hard.pointMult も掛ける。 */
export function composeConfig(base, gambitIds = [], { hard = false } = {}) {
  let c = hard ? mergeCfg(base, base.hard.rules) : mergeCfg(base, {});
  c = mergeCfg(c, { pointScale: hard ? base.hard.pointMult : 1 });
  const ids = Array.isArray(gambitIds) ? gambitIds : gambitIds ? [gambitIds] : [];
  for (const id of ids) {
    const g = GAMBITS.find((x) => x.id === id);
    if (g) c = mergeCfg(c, g.patch(c));
  }
  const m = c.pointScale ?? 1;
  if (m !== 1) {
    const s = c.score;
    const hardPenaltyScale = hard ? base.hard.pointMult : 1;
    c = mergeCfg(c, {
      score: {
        pairBase: Math.round(s.pairBase * m), rowClear: Math.round(s.rowClear * m), digitClear: Math.round(s.digitClear * m), stageClear: Math.round(s.stageClear * m),
        perfect: Math.round(s.perfect * m), addSaved: Math.round(s.addSaved * m), hintSaved: Math.round(s.hintSaved * m),
        hintWhenStuck: Math.round(s.hintWhenStuck * hardPenaltyScale), blindHintPenalty: Math.round(s.blindHintPenalty * hardPenaltyScale),
      },
      quest: { bonus: Math.round(c.quest.bonus * m) },
      special: { fuseBonus: Math.round(c.special.fuseBonus * m) },
    });
  }
  return c;
}

/** HARD の設定(単一 GAMBIT 互換ラッパー)。 */
export function hardConfig(base, gambitId = null) {
  return composeConfig(base, gambitId ? [gambitId] : [], { hard: true });
}

/** 種から n 枚を選ぶ(同じ種なら同じ組)。exclude に含まれる札は除く。 */
export function pickGambits(seed, n = 3, exclude = []) {
  let s = (seed >>> 0) || 1;
  const rnd = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
  const ex = new Set(exclude);
  const ids = GAMBITS.map((g) => g.id).filter((id) => !ex.has(id));
  for (let i = ids.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [ids[i], ids[j]] = [ids[j], ids[i]]; }
  return ids.slice(0, Math.min(n, ids.length));
}
