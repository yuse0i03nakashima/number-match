// 画面の描き直し(DOM)。盤面は <button class="cell"> の格子、HUD は数字と記号。
// 「状態 → 見た目」の一方向だけ。入力の処理は main.js。

import { WIDTH, rowOf } from './rules.js';
import { heatColor } from './fx.js';
import { sightLines, boardInsights } from './scoring.js';

export class Renderer {
  constructor(root) {
    this.root = root;
    this.$ = (id) => root.querySelector('#' + id);
    this.board = this.$('board');
    this.boardWrap = this.$('board-wrap');
    this.fitCells();
    this.alignGrid();
    addEventListener('resize', () => { this.fitCells(); this.alignGrid(); });
    if (typeof ResizeObserver !== 'undefined' && this.boardWrap && this.board) {
      this._ro = new ResizeObserver(() => { this.fitCells(); this.alignGrid(); });
      this._ro.observe(this.boardWrap);
      this._ro.observe(this.board);
    }
    if (document.fonts?.ready) document.fonts.ready.then(() => { this.fitCells(); this.alignGrid(); });
  }

  /**
   * 背景の方眼を .board のセル枠と 0px ズレで一致させる。
   * .board-wrap 基準の offsetLeft / offsetTop を使うため、shake / punch 等の transform の影響を受けない。
   */
  alignGrid() {
    if (this._alignPending) return;
    this._alignPending = true;
    requestAnimationFrame(() => {
      this._alignPending = false;
      if (!this.board || !this.boardWrap || this.boardWrap.clientWidth === 0) return;
      const rs = document.documentElement.style;
      rs.setProperty('--board-x', `${this.board.offsetLeft}px`);
      rs.setProperty('--board-y', `${this.board.offsetTop}px`);
    });
  }

  /**
   * 画面幅から 1 マスの大きさを決める(9 列・gap 0)。
   * 非整数 DPR(125%/150% 等)でもタイルの累積ズレが起きないようデバイスピクセル境界に揃える。
   */
  fitCells() {
    const wrapW = this.boardWrap?.clientWidth || 0;
    const avail = wrapW > 0 ? wrapW - 2 : Math.min(innerWidth, 520) - 26;
    let size = Math.max(32, Math.min(56, Math.floor(avail / WIDTH)));
    const dpr = globalThis.devicePixelRatio || 1;
    // 1.25x なら 4 の倍数、1.5x なら 2 の倍数に丸めてサブピクセルの累積ドリフトを防ぐ
    if (Math.abs(dpr * 4 - Math.round(dpr * 4)) < 0.01 && Math.abs(dpr - Math.round(dpr)) > 0.01) {
      const step = Math.abs(dpr * 2 - Math.round(dpr * 2)) < 0.01 ? 2 : 4;
      const snapped = Math.floor(size / step) * step;
      if (snapped >= 32) size = snapped;
    }
    document.documentElement.style.setProperty('--cell', size + 'px');
  }

  setHeat(heat) {
    document.documentElement.style.setProperty('--heat', heatColor(heat));
    document.documentElement.style.setProperty('--glow', heat.toFixed(2));
  }

  scoreCenter() {
    const r = this.$('hud-score').getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }

  renderBoard(board, { selected = null, hintPair = null, flashPairs = null, scopeTile = null, addedFrom = null, specials = null } = {}) {
    const flashSet = new Set();
    if (flashPairs) for (const [a, b] of flashPairs) { flashSet.add(a); flashSet.add(b); }
    const sight = selected !== null && board[selected] ? sightLines(board, selected) : null;
    const raySet = new Set(sight?.ray), reachSet = new Set(sight?.reach);
    const insights = boardInsights(board);
    const frag = document.createDocumentFragment();
    board.forEach((c, p) => {
      const el = document.createElement('button');
      el.type = 'button';
      el.className = 'cell' + (c === 0 ? ' empty' : '');
      el.dataset.pos = String(p);
      if (c !== 0) el.dataset.num = String(c);
      el.textContent = c === 0 ? '' : String(c);
      el.setAttribute('role', 'gridcell');
      if (c === 0) el.tabIndex = -1;
      if (c !== 0 && insights.almostRows.has(rowOf(p))) el.classList.add('row-almost');
      const sp = c !== 0 && specials ? specials[p] : null;
      if (sp?.type === 'gold') el.classList.add('sp-gold');
      if (sp?.type === 'fuse') {
        el.classList.add('sp-fuse');
        el.dataset.fuse = String(sp.left);
        if (sp.left <= 2) el.classList.add('urgent');
      }
      if (selected === p) el.classList.add('selected');
      if (raySet.has(p)) el.classList.add('ray');
      if (reachSet.has(p)) el.classList.add('reach');
      if (hintPair && (hintPair[0] === p || hintPair[1] === p)) el.classList.add('hint');
      if (flashSet.has(p)) el.classList.add('flash');
      if (scopeTile === p) el.classList.add('scope');
      if (addedFrom !== null && p >= addedFrom) {
        el.classList.add('added');
        el.style.animationDelay = `${Math.min(0.6, (p - addedFrom) * 0.012)}s`;
      }
      frag.appendChild(el);
    });
    this.board.replaceChildren(frag);
    this.renderDigits(insights);
    this.alignGrid();
  }

  renderDigits(insights) {
    const box = this.$('hud-digits');
    if (!box) return;
    if (!insights) { box.hidden = true; return; }
    box.hidden = false;
    const html = [];
    for (let d = 1; d <= 9; d++) {
      const cnt = insights.digitCounts[d] ?? 0;
      const cls = 'digit-chip' + (cnt === 0 ? ' zero' : insights.finishingDigits.has(d) ? ' finishing' : '');
      html.push(`<span class="${cls}" data-num="${d}"><span class="d-num">${d}</span><span class="d-cnt">${cnt}</span></span>`);
    }
    box.innerHTML = html.join('');
  }

  cellEl(pos) { return this.board.querySelector(`.cell[data-pos="${pos}"]`); }

  cellCenter(pos) {
    const el = this.cellEl(pos);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
  }

  rowRect(rowIndex) {
    const el = this.cellEl(rowIndex * WIDTH);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { y: r.top, h: r.height };
  }

  selectCell(pos, board = null) {
    const el = this.cellEl(pos);
    if (!el) return;
    el.classList.remove('selected', 'squash'); void el.offsetWidth;
    el.classList.add('selected', 'squash');
    this.clearSight();
    if (board) {
      const { ray, reach } = sightLines(board, pos);
      for (const p of ray) this.cellEl(p)?.classList.add('ray');
      for (const p of reach) this.cellEl(p)?.classList.add('reach');
    }
  }

  clearSight() {
    for (const el of this.board.querySelectorAll('.cell.ray, .cell.reach')) el.classList.remove('ray', 'reach');
  }

  markRemoving(i, j) {
    for (const p of [i, j]) this.cellEl(p)?.classList.add('removing');
  }
  markRowsRemoving(rowIndices) {
    for (const r of rowIndices) {
      for (let p = r * WIDTH; p < (r + 1) * WIDTH; p++) this.cellEl(p)?.classList.add('removing');
    }
  }
  shakeCell(pos) {
    const el = this.cellEl(pos);
    if (!el) return;
    el.classList.remove('shake'); void el.offsetWidth; el.classList.add('shake');
  }

  renderHud(game, now = Date.now()) {
    const run = game.run, st = game.stage, def = game.stageDef;
    if (!run || !st || !def) return;
    this.$('hud-stage-label').textContent = def.daily ? `DAILY ${def.dateKey.slice(5)}` : `STAGE ${String(def.stage).padStart(2, '0')}`;
    const gambitNames = game.gambitList?.map((g) => g.name).join('+') ?? '';
    const modeTag = game.classic
      ? ' · CLASSIC'
      : game.hard
        ? ` · HARD${gambitNames ? ' · ' + gambitNames : ''}`
        : game.rogue
          ? ` · ROGUE${gambitNames ? ' · ' + gambitNames : ''}`
          : '';
    this.$('hud-world-label').textContent = game.cfg.vsMode
      ? `VS · ${def.cellsCount}マス`
      : def.daily
        ? `DAILY · ${def.cellsCount}マス`
        : `WORLD ${game.worldOf(run.stageIndex) + 1}${def.extra ? ' · EX' : ''} · ${def.cellsCount}マス${modeTag}`;
    this.$('hud-score').textContent = run.score.toLocaleString('en-US');
    this.$('hud-chain').hidden = game.classic;
    this.$('hud-lives').hidden = game.classic || !!game.cfg.vsMode;
    this.$('hud-mult').textContent = `×${game.multiplier.toFixed(1)}`;
    this.$('hud-chain-fill').style.width = `${Math.round(game.heat * 100)}%`;
    this.setHeat(game.heat);
    this.renderGauge(game, now);
    this.renderFever(game, now);
    this.renderLives(run.lives, game.cfg.lives.max);
    this.renderAddButton(st.addsLeft, st.addsTotal ?? def.adds, game);
    this.renderHintButton(game);
  }

  renderHintButton(game) {
    const st = game.stage, tier = game.hintTier;
    const btn = this.$('btn-hint'), label = this.$('btn-hint-label'), sub = this.$('btn-hint-sub');
    btn.classList.remove('tier-hint', 'tier-flash', 'tier-scope', 'buy');
    btn.classList.add(`tier-${tier}`);
    const tierLabel = tier === 'hint' ? 'ヒント' : tier.toUpperCase();
    label.textContent = tierLabel;
    if (game.inFever) { sub.textContent = `FEVER −${game.cfg.fever.hintTimeCostMs / 1000}秒`; btn.disabled = false; return; }
    const shop = game.shopItems().find((e) => e.item === 'hint');
    if (st.hintsLeft <= 0 && shop && shop.can) {
      label.textContent = 'ヒント購入';
      sub.textContent = `${shop.price.toLocaleString('en-US')} コイン`;
      btn.classList.add('buy');
      btn.disabled = false;
      return;
    }
    const total = Math.max(game.cfg.hint.perStage, st.hintsLeft);
    const dots = [];
    for (let k = 0; k < total; k++) dots.push(`<span class="dot${k < st.hintsLeft ? '' : ' off'}"></span>`);
    sub.innerHTML = `<span class="stock">${dots.join('')}</span>`;
    btn.disabled = st.hintsLeft <= 0;
  }

  renderGauge(game, now) {
    const ratio = game.gaugeRatio(now);
    const fill = this.$('hud-gauge-fill');
    fill.style.width = `${Math.round(ratio * 100)}%`;
    fill.classList.toggle('low', ratio > 0 && ratio < 0.35 && !game.inFever);
  }

  renderFever(game, now) {
    const box = this.$('hud-fever');
    const on = game.inFever;
    const changed = box.hidden === on;
    box.hidden = !on;
    document.body.classList.toggle('fever', on);
    if (on) this.$('hud-fever-fill').style.width = `${Math.round(game.feverRatio(now) * 100)}%`;
    if (changed) this.alignGrid();
  }

  renderQuest(quest) {
    const box = this.$('hud-quest');
    if (!box) return;
    if (!quest) {
      if (!box.hidden) { box.hidden = true; this.alignGrid(); }
      return;
    }
    const wasHidden = box.hidden;
    box.hidden = false;
    box.classList.toggle('done', !!quest.done);
    box.classList.toggle('failed', !!quest.failed);
    const prog = quest.target > 1 ? ` (${Math.min(quest.progress, quest.target)}/${quest.target})` : '';
    this.$('hud-quest-text').textContent = `${quest.text}${prog}`;
    this.$('hud-quest-mark').textContent = quest.done ? '✓' : quest.failed ? '✗' : '';
    if (wasHidden) this.alignGrid();
  }

  renderLives(lives, max, { lost = false, gained = false } = {}) {
    const box = this.$('hud-lives');
    const hearts = [];
    for (let k = 0; k < max; k++) {
      const on = k < lives;
      let cls = 'heart' + (on ? '' : ' off');
      if (lost && k === lives) cls += ' lost';
      if (gained && k === lives - 1) cls += ' gain';
      hearts.push(`<span class="${cls}">♥</span>`);
    }
    box.innerHTML = hearts.join('');
  }

  renderAddButton(left, total, game = null) {
    const btn = this.$('btn-add');
    const label = this.$('btn-add-label');
    const sub = this.$('add-stock');
    const shop = game ? game.shopItems().find((e) => e.item === 'add') : null;
    btn.classList.remove('buy');
    if (left <= 0 && shop && shop.can) {
      btn.classList.remove('ctl-danger'); btn.classList.add('ctl-primary', 'buy');
      label.textContent = '追加購入';
      sub.textContent = `${shop.price.toLocaleString('en-US')} コイン`;
    } else if (left <= 0 && game && game.cfg.vsMode) {
      btn.classList.remove('ctl-primary'); btn.classList.add('ctl-danger');
      label.textContent = '終了する';
      sub.textContent = 'スコア確定';
    } else if (left <= 0) {
      btn.classList.remove('ctl-primary'); btn.classList.add('ctl-danger');
      label.textContent = 'ギブアップ';
      sub.textContent = game && game.classic ? 'スコア半分残る' : '♥−1 · 半分残る';
    } else {
      btn.classList.add('ctl-primary'); btn.classList.remove('ctl-danger');
      label.textContent = '＋ 追加';
      const dots = [];
      for (let k = 0; k < total; k++) dots.push(`<span class="dot${k < left ? '' : ' off'}"></span>`);
      sub.innerHTML = `<span class="stock">${dots.join('')}</span>`;
    }
    btn.disabled = false;
  }

  bumpScore() {
    const el = this.$('hud-score');
    el.classList.remove('bump'); void el.offsetWidth; el.classList.add('bump');
  }

  toast(text, ms = 2000) {
    const el = this.$('toast');
    el.textContent = text; el.hidden = false; el.classList.add('show');
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => el.classList.remove('show'), ms);
  }

  showOverlay(html) {
    const ov = this.$('overlay');
    this.$('overlay-card').innerHTML = html;
    ov.hidden = false;
    return this.$('overlay-card');
  }
  hideOverlay() { this.$('overlay').hidden = true; }

  animateStars(card, count) {
    const stars = card.querySelectorAll('.star');
    stars.forEach((s, k) => {
      setTimeout(() => { s.classList.add('show'); if (k < count) s.classList.add('on'); }, 250 + k * 260);
    });
  }
}
