// 効果音(WebAudio で合成。音源ファイルなし)。
// 調は BGM と同じ E メジャー(平行短調は C# マイナー)。
// noteFreq(degree) は 7 音の長音階インデックス(0=E4, 2=G#4, 4=B4, 7=E5, 9=G#5, 11=B5, 14=E6)。

const MAJOR = [0, 2, 4, 5, 7, 9, 11];
const E4 = 329.6276;

function noteFreq(degree) {
  const octave = Math.floor(degree / MAJOR.length);
  const semi = MAJOR[((degree % MAJOR.length) + MAJOR.length) % MAJOR.length] + 12 * octave;
  return E4 * Math.pow(2, semi / 12);
}

export class Sound {
  constructor(volume = 0.35) {
    this.volume = volume;
    this.ctx = null;
    this.master = null;
    this.comp = null;
    this.noiseBuf = null;
    this.enabled = this.loadEnabled();
    this.pack = 'synth';   // 'synth' | 'bell' | 'chiptune' | 'marimba'
  }

  setPack(pack) {
    if (['synth', 'bell', 'chiptune', 'marimba'].includes(pack)) this.pack = pack;
  }

  loadEnabled() {
    try { return localStorage.getItem('numbermatch.sound') !== 'off'; } catch { return true; }
  }
  setEnabled(on) {
    this.enabled = on;
    try { localStorage.setItem('numbermatch.sound', on ? 'on' : 'off'); } catch { /* 無視 */ }
    if (this.ctx && this.master) {
      const t = this.ctx.currentTime;
      this.master.gain.cancelScheduledValues(t);
      this.master.gain.setTargetAtTime(on ? this.volume : 0.0001, t, 0.02);
    }
  }

  // AudioContext はユーザー操作の後でないと鳴らせない。iOS Safari の 'interrupted' 状態にも対応。
  ensure() {
    if (this.ctx) {
      if (this.ctx.state !== 'running') this.ctx.resume().catch(() => {});
      return true;
    }
    const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AC) return false;
    this.ctx = new AC();
    this.master = this.ctx.createGain();
    this.master.gain.value = this.enabled ? this.volume : 0.0001;
    // 薄いディレイ(残響)
    const delay = this.ctx.createDelay(0.5); delay.delayTime.value = 0.15;
    const fb = this.ctx.createGain(); fb.gain.value = 0.2;
    const wet = this.ctx.createGain(); wet.gain.value = 0.22;
    // 最終段の共通リミッター/コンプレッサー(Music からも合流してクリップを防ぐ)
    this.comp = this.ctx.createDynamicsCompressor();
    this.comp.threshold.value = -12; this.comp.knee.value = 8; this.comp.ratio.value = 8;
    this.comp.attack.value = 0.003; this.comp.release.value = 0.18;
    this.comp.connect(this.ctx.destination);
    this.master.connect(this.comp);
    this.master.connect(delay); delay.connect(fb); fb.connect(delay); delay.connect(wet); wet.connect(this.comp);
    // 共有ノイズバッファ(1 秒)
    const len = this.ctx.sampleRate;
    this.noiseBuf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const d = this.noiseBuf.getChannelData(0);
    for (let k = 0; k < len; k++) d[k] = Math.random() * 2 - 1;
    return true;
  }

  tone(freq, { type = 'triangle', dur = 0.25, gain = 0.5, attack = 0.005, when = 0, detune = 0, lowpass = 4000 } = {}) {
    if (!this.enabled || !this.ensure()) return;
    const ctx = this.ctx, t0 = ctx.currentTime + when;
    const safeDur = Math.max(0.02, dur);
    const atk = Math.min(attack, safeDur * 0.4);
    const osc = ctx.createOscillator();
    osc.type = type; osc.frequency.value = freq; osc.detune.value = detune;
    const filt = ctx.createBiquadFilter(); filt.type = 'lowpass'; filt.frequency.value = lowpass;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t0 + atk);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + safeDur);
    osc.connect(filt); filt.connect(g); g.connect(this.master);
    osc.start(t0); osc.stop(t0 + safeDur + 0.02);
  }

  noise({ dur = 0.3, gain = 0.3, from = 400, to = 2400, when = 0 } = {}) {
    if (!this.enabled || !this.ensure() || !this.noiseBuf) return;
    const ctx = this.ctx, t0 = ctx.currentTime + when;
    const safeDur = Math.max(0.02, Math.min(0.95, dur));
    const src = ctx.createBufferSource(); src.buffer = this.noiseBuf;
    const filt = ctx.createBiquadFilter(); filt.type = 'bandpass'; filt.Q.value = 0.8;
    filt.frequency.setValueAtTime(from, t0); filt.frequency.exponentialRampToValueAtTime(to, t0 + safeDur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(Math.max(0.0002, gain), t0 + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + safeDur);
    src.connect(filt); filt.connect(g); g.connect(this.master);
    src.start(t0, 0, safeDur + 0.02);
  }

  // ---------- 場面ごとの音(すべて E メジャー / C# マイナーに調和) ----------
  select() { this.tone(noteFreq(7), { type: 'sine', dur: 0.075, gain: 0.18 }); }      // E5
  deselect() { this.tone(noteFreq(4), { type: 'sine', dur: 0.06, gain: 0.13 }); }     // B4

  // 消去音: チェーン数に応じて E メジャーの音階を上昇(上限は E6 付近で耳に刺さらない音域)
  remove(chain, heat = 0) {
    const idx = Math.min(Math.max(0, chain - 1), 11);
    const f = noteFreq(idx);
    if (this.pack === 'bell') {
      this.tone(f * 2, { type: 'sine', dur: 0.48, gain: 0.32, attack: 0.002, lowpass: 5200 });
      this.tone(f * 3, { type: 'sine', dur: 0.22, gain: 0.1, attack: 0.002, lowpass: 5500 });
      this.tone(f, { type: 'triangle', dur: 0.36, gain: 0.16, attack: 0.004 });
      return;
    }
    if (this.pack === 'chiptune') {
      this.tone(f, { type: 'square', dur: 0.15, gain: 0.22, attack: 0.002, lowpass: 2600 + heat * 1800 });
      this.tone(f * 2, { type: 'square', dur: 0.09, gain: 0.09, when: 0.03, attack: 0.002, lowpass: 3000 });
      return;
    }
    if (this.pack === 'marimba') {
      this.tone(f, { type: 'sine', dur: 0.24, gain: 0.5, attack: 0.002, lowpass: 2400 });
      this.tone(f * 3, { type: 'sine', dur: 0.055, gain: 0.11, attack: 0.001, lowpass: 3600 });
      this.noise({ dur: 0.025, gain: 0.06, from: 900, to: 400 });
      return;
    }
    this.tone(f, { type: 'triangle', dur: 0.3, gain: 0.46, lowpass: 3000 + heat * 2600 });
    this.tone(f * 2, { type: 'sine', dur: 0.16, gain: 0.11 });
    this.noise({ dur: 0.045, gain: 0.045, from: 1500, to: 600 });
  }

  // 特殊タイル: GOLD / ターゲット達成
  goldHit() {
    [7, 9, 11, 14].forEach((k, n) => this.tone(noteFreq(k), { type: 'sine', dur: 0.28, gain: 0.24, when: 0.03 + n * 0.04 }));
  }
  fuseHit() {
    [4, 7, 9, 11, 14].forEach((k, n) => this.tone(noteFreq(k), { type: 'triangle', dur: 0.32, gain: 0.26, when: 0.04 + n * 0.04 }));
    this.noise({ dur: 0.16, gain: 0.1, from: 600, to: 2800, when: 0.04 });
  }

  // 行消し: 1 行目は E5 主和音(E-G#-B-E')から。連続で響きが広がり、高音域も破綻しない
  rowClear(count = 1, streak = 0) {
    const shift = Math.min(Math.max(0, count - 1), 2) + Math.min(streak, 2);
    const base = 7 + (shift === 0 ? 0 : shift === 1 ? 2 : shift === 2 ? 4 : 7); // E / G# / B / E' (すべて E メジャー和音構成音)
    const voicing = [0, 2, 4, 7, 9, 11].slice(0, 4 + Math.min(streak, 2));
    voicing.forEach((k, n) => {
      this.tone(noteFreq(Math.min(18, base + k)), { type: 'triangle', dur: 0.5 + streak * 0.04, gain: 0.34, when: n * 0.045, lowpass: 4500 });
      if (streak >= 2) this.tone(noteFreq(Math.min(18, base + k)) / 2, { type: 'sine', dur: 0.55, gain: 0.15, when: n * 0.045 });
    });
    this.noise({ dur: 0.3 + streak * 0.04, gain: 0.14 + streak * 0.02, from: 320, to: 2800 });
  }

  // FEVER 中にペアを消した: E メジャーの明るい 3 和音
  feverHit(step = 0) {
    const roots = [7, 9, 11, 12, 11, 9, 7];
    const base = roots[step % roots.length];
    [0, 2, 4, 7].forEach((k, n) => this.tone(noteFreq(Math.min(18, base + k)), { type: 'triangle', dur: 0.35, gain: 0.24, when: 0.02 + n * 0.032, lowpass: 4800 }));
    this.noise({ dur: 0.2, gain: 0.09, from: 400, to: 2400, when: 0.02 });
  }

  // 数字全消し(DIGIT CLEAR): B4 → E5 → G#5 → B5 の爽やかな上昇
  digitClear(count = 1) {
    [4, 7, 9, 11].forEach((k, n) => this.tone(noteFreq(k), { type: 'sine', dur: 0.32, gain: 0.25, when: 0.05 + n * 0.055 }));
    if (count > 1) [9, 11, 14].forEach((k, n) => this.tone(noteFreq(k), { type: 'triangle', dur: 0.36, gain: 0.22, when: 0.28 + n * 0.055 }));
  }

  chainDecay() { this.tone(noteFreq(0) / 2, { type: 'sine', dur: 0.14, gain: 0.14, lowpass: 900 }); }

  feverStart() {
    [7, 9, 11, 14, 16, 18].forEach((k, n) => this.tone(noteFreq(k), { type: 'triangle', dur: 0.45, gain: 0.3, when: n * 0.055, lowpass: 5200 }));
    this.noise({ dur: 0.65, gain: 0.18, from: 250, to: 3600 });
  }
  feverEnd() {
    [11, 9, 7].forEach((k, n) => this.tone(noteFreq(k), { type: 'sine', dur: 0.38, gain: 0.22, when: n * 0.11 }));
  }
  giveUp() { [5, 2, 0].forEach((k, n) => this.tone(noteFreq(k), { type: 'triangle', dur: 0.45, gain: 0.26, when: n * 0.16, lowpass: 1400 })); }

  invalid() { this.tone(noteFreq(-3), { type: 'sine', dur: 0.11, gain: 0.22, lowpass: 700 }); }

  add() { this.noise({ dur: 0.38, gain: 0.2, from: 220, to: 1700 }); this.tone(noteFreq(2), { type: 'sine', dur: 0.28, gain: 0.18, when: 0.08 }); }

  flash() { [7, 9, 11, 14].forEach((k, n) => this.tone(noteFreq(k), { type: 'sine', dur: 0.12, gain: 0.2, when: n * 0.045 })); }
  scope() { this.tone(noteFreq(11), { type: 'sine', dur: 0.42, gain: 0.22 }); this.tone(noteFreq(14), { type: 'sine', dur: 0.42, gain: 0.14, when: 0.09 }); }
  scopeMiss() { this.tone(noteFreq(0) / 2, { type: 'triangle', dur: 0.24, gain: 0.26, lowpass: 800 }); }
  hint() { this.tone(noteFreq(7), { type: 'sine', dur: 0.18, gain: 0.22 }); this.tone(noteFreq(11), { type: 'sine', dur: 0.28, gain: 0.22, when: 0.11 }); }

  // ステージクリア: E メジャーの明るいファンファーレと主和音解決
  stageClear() {
    [7, 9, 11, 12, 14].forEach((k, n) => this.tone(noteFreq(k), { type: 'triangle', dur: 0.48, gain: 0.34, when: n * 0.085, lowpass: 4800 }));
    this.tone(noteFreq(14), { type: 'triangle', dur: 1.0, gain: 0.3, when: 0.48, lowpass: 4500 });
    this.tone(noteFreq(11), { type: 'sine', dur: 1.0, gain: 0.2, when: 0.48 });
    this.tone(noteFreq(9), { type: 'sine', dur: 1.0, gain: 0.18, when: 0.48 });
    this.tone(noteFreq(7), { type: 'sine', dur: 1.0, gain: 0.2, when: 0.48 });
  }

  // パーフェクト / 勝利: delay を呼び出し側から制御でき、E6 へ解決する
  perfect(delay = 0) {
    [9, 11, 13, 14, 16].forEach((k, n) => this.tone(noteFreq(k), { type: 'sine', dur: 0.46, gain: 0.26, when: delay + n * 0.065 }));
    this.tone(noteFreq(14), { type: 'triangle', dur: 0.75, gain: 0.24, when: delay + 0.34, lowpass: 4500 });
  }

  // 失敗 / ゲームオーバー: BGM(E メジャー)とぶつからない平行短調(C#m)の下降
  fail() {
    [5, 4, 2, 0].forEach((k, n) => this.tone(noteFreq(k), { type: 'triangle', dur: 0.5, gain: 0.28, when: n * 0.14, lowpass: 1500 }));
  }

  runOver() {
    [5, 2, 0, -2].forEach((k, n) => this.tone(noteFreq(k), { type: 'triangle', dur: 0.75, gain: 0.3, when: n * 0.2, lowpass: 1200 }));
  }

  // ---------- スロット ----------
  slotStart() { this.noise({ dur: 0.16, gain: 0.12, from: 200, to: 1700 }); this.tone(noteFreq(0), { type: 'square', dur: 0.075, gain: 0.11, lowpass: 1800 }); }
  slotStop() { this.tone(noteFreq(7), { type: 'square', dur: 0.055, gain: 0.14, lowpass: 2200 }); this.noise({ dur: 0.045, gain: 0.07, from: 1200, to: 600 }); }
  slotLamp() { [11, 14, 16].forEach((k, n) => this.tone(noteFreq(k), { type: 'sine', dur: 0.12, gain: 0.2, when: n * 0.055 })); }
  slotWin(level = 0) {
    const notes = level === 2 ? [7, 9, 11, 14, 16, 18] : level === 1 ? [7, 9, 11, 14] : [7, 11];
    notes.forEach((k, n) => this.tone(noteFreq(k), { type: 'triangle', dur: 0.28 + level * 0.09, gain: 0.28, when: n * 0.05, lowpass: 5000 }));
    if (level >= 1) this.noise({ dur: 0.26, gain: 0.1, from: 400, to: 2800 });
  }
  slotReach(big = false) {
    const base = big ? 11 : 7;
    [0, 2, 4, 7].forEach((k, n) => this.tone(noteFreq(base + k), { type: big ? 'square' : 'triangle', dur: 0.13, gain: big ? 0.16 : 0.2, when: n * 0.065, lowpass: 2600 }));
    if (big) this.noise({ dur: 0.4, gain: 0.08, from: 220, to: 2200 });
  }
  coin(k = 0) { this.tone(noteFreq(11 + (k % 4)), { type: 'sine', dur: 0.065, gain: 0.16 }); }
  slotBonus() {
    [7, 9, 11, 14, 11, 14, 16, 18, 21].forEach((k, n) => this.tone(noteFreq(k), { type: 'triangle', dur: 0.34, gain: 0.28, when: n * 0.095, lowpass: 5200 }));
    this.noise({ dur: 0.5, gain: 0.13, from: 300, to: 3200 });
  }

  lifeGain() { [7, 11, 14].forEach((k, n) => this.tone(noteFreq(k), { type: 'sine', dur: 0.32, gain: 0.26, when: n * 0.075 })); }

  stuck() { this.tone(noteFreq(4), { type: 'sine', dur: 0.22, gain: 0.18 }); this.tone(noteFreq(2), { type: 'sine', dur: 0.32, gain: 0.18, when: 0.14 }); }
}

export function vibrate(pattern) {
  try { navigator.vibrate?.(pattern); } catch { /* 無視 */ }
}
