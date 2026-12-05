import { SWEET_MELODIES, DEFAULT_SWEET_MELODY, SWEET_MELODY_LEN } from './melodies.js';
// 生成 BGM(音源ファイルを使わず、WebAudio で合成する電子音の曲)。
//
// 構成:
//   1 曲目 dance (BPM 124、4 小節 vi → IV → I → V)
//   2 曲目 sweet (BPM 148、8 小節。melodies.js のオリジナル旋律)
//   調は config.js の tonic(既定 E メジャー = 64)。効果音(audio.js)と同じ調で調和する。
//   小節頭でのみ曲・テンポ・層を切り替え、曲切替時は step を 0 へリセットして必ず 1 小節目から開始する。

const STEPS_PER_BAR = 16;
const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);

const PROGRESSION = [
  { degree: 9, minor: true },    // vi
  { degree: 5, minor: false },   // IV
  { degree: 0, minor: false },   // I
  { degree: 7, minor: false },   // V
];
const PENTA_DEGREES = [0, 2, 4, 7, 9];

function buildChords(tonic) {
  return PROGRESSION.map(({ degree, minor }) => {
    const root = tonic - 12 + degree;
    const third = root + (minor ? 3 : 4);
    return { root, notes: [root, third, root + 7] };
  });
}
function buildPenta(tonic) {
  const out = [];
  for (let oct = 0; oct < 2; oct++) for (const d of PENTA_DEGREES) out.push(tonic + 12 * oct + d);
  return out;
}

const SWEET_PROGRESSION = [
  { degree: 5, kind: 'maj7' },   // IVmaj7
  { degree: 4, kind: '7' },      // III7
  { degree: 9, kind: 'm7' },     // vi7
  { degree: 0, kind: '7' },      // I7
  { degree: 5, kind: 'maj7' },   // IVmaj7
  { degree: 7, kind: 'maj' },    // V
  { degree: 4, kind: 'm7' },     // iii7
  { degree: 2, kind: '7' },      // II7
];
const SWEET_INTERVALS = { maj7: [0, 4, 7, 11], maj: [0, 4, 7, 12], min: [0, 3, 7, 12], m7: [0, 3, 7, 10], '7': [0, 4, 7, 10] };
function buildSweetChords(tonic, progression = SWEET_PROGRESSION) {
  const one = ({ degree, kind }) => {
    const root = tonic - 12 + degree;
    return { root, notes: SWEET_INTERVALS[kind].map((i) => root + i) };
  };
  return progression.map((p) => ({ ...one(p), half: p.half ? one(p.half) : null }));
}

function makeSoftCurve() {
  const n = 1024, curve = new Float32Array(n);
  for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1; curve[i] = Math.tanh(x * 2.0); }
  return curve;
}

export class Music {
  constructor(cfg) {
    this.cfg = cfg;
    this.tonic = cfg.tonic ?? 64;
    this.bpm = cfg.bpm ?? 124;
    this.stepSec = 60 / this.bpm / 4;
    this.song = 'dance';
    this.pendingSong = null;
    this.sweetBpm = cfg.sweetBpm ?? 148;
    const def = SWEET_MELODIES[DEFAULT_SWEET_MELODY];
    this.sweetMelody = cfg.sweetMelody ?? def.notes;
    this.sweetMelodyLen = cfg.sweetMelodyLen ?? def.length ?? SWEET_MELODY_LEN;
    this.sweetProgression = cfg.sweetProgression ?? def.progression ?? SWEET_PROGRESSION;
    this.sweetStyle = cfg.sweetStyle ?? def.style ?? { lead: 'soft', hatOff: false };
    this.sweetTonic = cfg.sweetTonic ?? null;
    this.melodyOnly = false;
    this.chords = buildChords(this.tonic);
    this.penta = buildPenta(this.tonic);
    this.ctx = null;
    this.heat = 0;
    this.fever = false;
    this.ducked = false;
    this.enabled = true;
    this.playing = false;
    this.layers = 1;
    this.calm = null;
    this.pendingBpm = null;
    this.step = 0;
    this.nextTime = 0;
    this.timer = null;
  }

  /** AudioContext に接続する。dest に共通コンプレッサーを渡すと SE との合算クリップを防げる。 */
  attach(ctx, dest = null) {
    if (this.ctx) return;
    this.ctx = ctx;
    this.master = ctx.createGain(); this.master.gain.value = 0.0001;
    this.pump = ctx.createGain(); this.pump.gain.value = 1;
    this.lowpass = ctx.createBiquadFilter(); this.lowpass.type = 'lowpass'; this.lowpass.frequency.value = 3500; this.lowpass.Q.value = 0.8;
    this.comp = ctx.createDynamicsCompressor();
    this.comp.threshold.value = -14; this.comp.knee.value = 8; this.comp.ratio.value = 6; this.comp.attack.value = 0.003; this.comp.release.value = 0.2;
    this.analyser = ctx.createAnalyser(); this.analyser.fftSize = 256; this.analyser.smoothingTimeConstant = 0.5;
    this.bins = new Uint8Array(this.analyser.frequencyBinCount);
    // リード用エコー
    this.delay = ctx.createDelay(1.0); this.delay.delayTime.value = this.stepSec * 3;
    this.delayFb = ctx.createGain(); this.delayFb.gain.value = 0.32;
    this.delayOut = ctx.createGain(); this.delayOut.gain.value = 0.26;
    this.delay.connect(this.delayFb); this.delayFb.connect(this.delay); this.delay.connect(this.delayOut); this.delayOut.connect(this.lowpass);
    // バス構成
    this.padBus = ctx.createGain(); this.padBus.gain.value = 1;
    this.padBus.connect(this.lowpass);
    this.drumBus = ctx.createGain(); this.drumBus.gain.value = 1;
    this.drumBus.connect(this.pump);
    // 808 ベース用共有シェイパー(毎音生成しない)
    this.bassShaper = ctx.createWaveShaper();
    this.bassShaper.curve = makeSoftCurve();
    this.bassOut = ctx.createGain(); this.bassOut.gain.value = 0.42;
    this.bassShaper.connect(this.bassOut); this.bassOut.connect(this.drumBus);

    this.lowpass.connect(this.pump);
    this.pump.connect(this.master);
    this.master.connect(this.comp);
    this.comp.connect(this.analyser);
    this.analyser.connect(dest ?? ctx.destination);
    // ノイズバッファ(1 秒)
    const len = ctx.sampleRate;
    this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  }

  /** グラフを解放する(lab.html で作り直す際のリーク防止)。 */
  dispose() {
    this.stop(0.05);
    try { this.analyser?.disconnect(); } catch { /* 無視 */ }
    this.ctx = null;
  }

  setEnabled(on) { this.enabled = on; this.updateMaster(); }

  play() {
    if (!this.ctx || this.playing) return;
    if (this.pendingSong) this.applySong(this.pendingSong);
    if (this.pendingBpm !== null) {
      this.bpm = this.pendingBpm;
      this.stepSec = 60 / this.bpm / 4;
      this.pendingBpm = null;
    }
    this.playing = true;
    this.step = 0;
    const t = this.ctx.currentTime;
    this.nextTime = t + 0.08;
    this.layers = this.layersFor(this.heat);
    this.delay.delayTime.cancelScheduledValues(t);
    this.delay.delayTime.setValueAtTime(this.stepSec * 3, t);
    this.pump.gain.cancelScheduledValues(t); this.pump.gain.setValueAtTime(1, t);
    this.padBus.gain.cancelScheduledValues(t); this.padBus.gain.setValueAtTime(1, t);
    // フェードイン: 先に cancel → 0.0001 → target へランプ
    this.master.gain.cancelScheduledValues(t);
    this.master.gain.setValueAtTime(0.0001, t);
    this.master.gain.setTargetAtTime(this.targetVolume(), t, 0.35);
    this.timer = setInterval(() => this.schedule(), 40);
  }

  stop(fade = 0.6) {
    if (!this.playing) return;
    this.playing = false;
    if (this.timer !== null) { clearInterval(this.timer); this.timer = null; }
    if (!this.ctx || !this.master) return;
    const t = this.ctx.currentTime;
    this.master.gain.cancelScheduledValues(t);
    this.master.gain.setValueAtTime(Math.max(0.0001, this.master.gain.value), t);
    this.master.gain.setTargetAtTime(0.0001, t, Math.max(0.02, fade / 4));
  }

  /** タブ復帰時に古いスケジューラ時刻を引きずらないよう再同期する。 */
  resync() {
    if (!this.playing || !this.ctx) return;
    const now = this.ctx.currentTime;
    if (this.nextTime < now - 0.1) {
      // 小節の頭か最も近い拍の頭に丸めて再開
      const rem = this.step % 4;
      if (rem !== 0) this.step += (4 - rem);
      this.nextTime = now + 0.06;
    }
  }

  layersFor(heat) {
    const cap = this.calm ? this.calm.maxLayers : 4;
    if (this.fever && !(this.calm && this.calm.feverCalm)) return Math.min(4, cap);
    const n = heat >= 0.75 ? 4 : heat >= 0.5 ? 3 : heat >= 0.25 ? 2 : 1;
    return Math.min(n, cap);
  }

  setCalm(settings) {
    const wasCalm = !!this.calm;
    this.calm = settings;
    this.pendingBpm = this.bpmFor(this.song);
    if (!this.playing) {
      this.bpm = this.pendingBpm;
      this.stepSec = 60 / this.bpm / 4;
      this.pendingBpm = null;
      if (this.ctx) this.delay.delayTime.setValueAtTime(this.stepSec * 3, this.ctx.currentTime);
    }
    if (wasCalm !== !!settings) this.layers = this.layersFor(this.heat);
    this.updateMaster(0.6);
  }

  targetVolume() {
    if (!this.enabled) return 0.0001;
    const base = this.calm ? this.calm.volume : this.cfg.volume;
    return Math.max(0.0001, base * (0.9 + this.heat * 0.2) * (this.ducked ? 0.35 : 1));
  }
  updateMaster(tc = 0.4) {
    if (!this.master || !this.playing) return;
    const t = this.ctx.currentTime;
    this.master.gain.cancelScheduledValues(t);
    this.master.gain.setTargetAtTime(this.targetVolume(), t, tc / 3);
  }

  setHeat(heat) {
    heat = Math.max(0, Math.min(1, heat));
    if (Math.abs(heat - this.heat) < 0.005 && this.ctx) return;
    this.heat = heat;
    if (!this.ctx) return;
    if (!this.fever || (this.calm && this.calm.feverCalm)) {
      const base = this.song === 'sweet' ? 6000 : 3500;
      const cutoff = base * Math.pow(13000 / base, heat);
      this.lowpass.frequency.setTargetAtTime(cutoff, this.ctx.currentTime, 0.5);
    }
    this.updateMaster(0.6);
  }
  setFever(on) {
    if (this.fever === on) return;
    this.fever = on;
    if (!on && this.ctx) {
      const base = this.song === 'sweet' ? 6000 : 3500;
      const cutoff = base * Math.pow(13000 / base, this.heat);
      this.lowpass.frequency.cancelScheduledValues(this.ctx.currentTime);
      this.lowpass.frequency.setTargetAtTime(cutoff, this.ctx.currentTime, 0.4);
    }
  }

  setSong(name) {
    if (name !== 'dance' && name !== 'sweet') return;
    if (name === this.song && !this.pendingSong) return;
    if (this.playing) { this.pendingSong = name; return; }
    this.applySong(name);
  }
  setSweetMelody(notes, len) { this.sweetMelody = notes; this.sweetMelodyLen = len ?? SWEET_MELODY_LEN; }
  setSweetProgression(p) { this.sweetProgression = p ?? SWEET_PROGRESSION; if (this.song === 'sweet') this.chords = buildSweetChords(this.tonicFor('sweet'), this.sweetProgression); }
  setSweetStyle(st) { this.sweetStyle = { lead: 'soft', hatOff: false, ...(st ?? {}) }; }
  setSweetTonic(t) { this.sweetTonic = t ?? null; if (this.song === 'sweet') this.chords = buildSweetChords(this.tonicFor('sweet'), this.sweetProgression); }
  tonicFor(song) { return song === 'sweet' && this.sweetTonic != null ? this.sweetTonic : this.tonic; }
  bpmFor(song) {
    if (this.calm) return this.calm.bpm;
    return song === 'sweet' ? this.sweetBpm : (this.cfg.bpm ?? 124);
  }
  applySong(name) {
    this.song = name;
    this.pendingSong = null;
    this.chords = name === 'sweet' ? buildSweetChords(this.tonicFor('sweet'), this.sweetProgression) : buildChords(this.tonic);
    this.pendingBpm = this.bpmFor(name);
    // 曲の切り替え時は必ず 1 小節目から開始する
    this.step = 0;
    if (!this.playing) {
      this.bpm = this.pendingBpm;
      this.stepSec = 60 / this.bpm / 4;
      this.pendingBpm = null;
      if (this.ctx) this.delay.delayTime.setValueAtTime(this.stepSec * 3, this.ctx.currentTime);
    }
    if (this.ctx) { const h = this.heat; this.heat = -1; this.setHeat(h); }
  }
  duck(on) { if (this.ducked !== on) { this.ducked = on; this.updateMaster(0.4); } }

  level() {
    if (!this.analyser || !this.playing || !this.enabled) return 0;
    this.analyser.getByteFrequencyData(this.bins);
    let sum = 0;
    const n = Math.min(20, this.bins.length);
    for (let i = 0; i < n; i++) sum += this.bins[i];
    return Math.min(1, sum / n / 190);
  }

  // ---------- スケジューラ ----------
  schedule() {
    if (!this.playing || !this.ctx || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    // バックグラウンド・スリープ復帰などで大きく遅れたら過去ノートをまとめて鳴らさず再同期
    if (this.nextTime < now - 0.12) {
      const rem = this.step % STEPS_PER_BAR;
      if (rem !== 0) this.step += (STEPS_PER_BAR - rem);
      this.nextTime = now + 0.06;
    }
    const ahead = now + 0.18;
    while (this.nextTime < ahead) {
      let s = this.step % STEPS_PER_BAR;
      let bar = Math.floor(this.step / STEPS_PER_BAR);
      if (s === 0) {
        if (this.pendingSong) {
          this.applySong(this.pendingSong);
          s = 0; bar = 0;
        }
        if (this.pendingBpm !== null) {
          this.bpm = this.pendingBpm;
          this.stepSec = 60 / this.bpm / 4;
          this.delay.delayTime.setTargetAtTime(this.stepSec * 3, this.nextTime, 0.04);
          this.pendingBpm = null;
        }
        this.layers = this.layersFor(this.heat);
        this.playBar(this.nextTime, bar);
      }
      this.playStep(this.nextTime, bar, s);
      this.nextTime += this.stepSec;
      this.step += 1;
    }
  }

  chordAt(bar) { return this.chords[bar % this.chords.length]; }
  chordAtStep(bar, s) { const c = this.chordAt(bar); return c.half && s >= STEPS_PER_BAR / 2 ? c.half : c; }

  playBar(t, bar) { if (this.song === 'sweet') this.playBarSweet(t, bar); else this.playBarDance(t, bar); }
  playStep(t, bar, s) { if (this.song === 'sweet') this.playStepSweet(t, bar, s); else this.playStepDance(t, bar, s); }

  // ---------- 2 曲目 sweet ----------
  playBarSweet(t, bar) {
    if (this.melodyOnly) return;
    const chord = this.chordAt(bar);
    const barLen = this.stepSec * STEPS_PER_BAR;
    const parts = chord.half ? [[chord, t, barLen / 2], [chord.half, t + barLen / 2, barLen / 2]] : [[chord, t, barLen]];
    for (const [c, t0, len] of parts) {
      const ov = chord.half ? 0.16 : 0.28;
      for (const m of c.notes) {
        for (const det of [-6, 6]) {
          this.tone({ t: t0, freq: mtof(m + 12), type: 'triangle', detune: det, dur: len + ov, gain: this.sweetStyle.padGain ?? 0.03, attack: chord.half ? 0.1 : 0.22, release: ov + 0.1, cutoff: 2800, bus: this.padBus });
        }
      }
    }
    if (this.fever && !(this.calm && this.calm.feverCalm)) {
      this.lowpass.frequency.cancelScheduledValues(t);
      this.lowpass.frequency.setTargetAtTime(5500, t, 0.03);
      this.lowpass.frequency.exponentialRampToValueAtTime(14500, t + barLen * 0.5);
      this.lowpass.frequency.exponentialRampToValueAtTime(6500, t + barLen);
    }
  }

  playStepSweet(t, bar, s) {
    const chord = this.chordAtStep(bar, s);
    const L = this.layers;
    const v = chord.notes;
    const calmMode = !!this.calm;
    const wild = this.fever && !(this.calm && this.calm.feverCalm);
    const st = this.sweetStyle;

    if (!this.melodyOnly) {
      // CLASSIC(calmMode)ではドラム・重低音ベースを鳴らさず穏やかなパッドと撥弦だけにする
      if (!calmMode) {
        if (s % 4 === 0) {
          this.kick(t, st.kick === 'tight');
          if (st.pump) {
            // 8ms で滑らかに凹ませてクリックノイズを防ぐ
            this.padBus.gain.cancelScheduledValues(t);
            this.padBus.gain.setValueAtTime(1, t);
            this.padBus.gain.linearRampToValueAtTime(0.45, t + 0.008);
            this.padBus.gain.linearRampToValueAtTime(1, t + this.stepSec * 3);
          }
        }
        if (s === 4 || s === 12) { if (st.clap) this.clap(t); else this.snare(t); }
        const roll = L >= 3 && bar % 2 === 1 && s >= 13;
        if (st.hatOff && !roll && !wild) { if (s % 4 === 2) this.hat(t, 0.1, true); else this.hat(t, 0.025); }
        else if (s % 2 === 0 || roll || wild) this.hat(t, roll ? 0.065 : s % 4 === 2 ? 0.095 : 0.055, s === 14 && !roll);

        const bassAt = { 0: 6, 6: 2, 8: 4, 12: 2, 14: 2 };
        if (st.bass === 'eighths') {
          // スマホスピーカーでも基音が聞こえるオクターブ(chord.root - 12)で 8 分刻み
          if (s % 2 === 0) this.bass808(t, mtof(chord.root - 12), this.stepSec * 1.65, 1.0);
        } else if (bassAt[s]) {
          const m = chord.root - 12 + (s === 14 ? 12 : s === 12 ? 7 : 0);
          this.bass808(t, mtof(m), this.stepSec * bassAt[s], s === 0 ? 1.4 : 1.1);
        }
      } else if (s % 4 === 2) {
        // CLASSIC モード用の控えめな撥弦アクセント
        const m = v[(bar + Math.floor(s / 4)) % v.length] + 12;
        this.tone({ t, freq: mtof(m), type: 'triangle', dur: 0.32, gain: 0.12, attack: 0.005, release: 0.25, cutoff: 4200 });
      }

      const stabs = { 0: 0.12, 3: 0.09, 6: 0.11, 10: 0.09, 12: 0.075, 14: 0.1 };
      if (stabs[s] && st.stabs !== false && (!calmMode || s % 4 === 0)) {
        for (const [i, m] of v.entries()) this.pluck(t + i * 0.005, mtof(m + 12), stabs[s] * (calmMode ? 0.55 : 1) * (i === 0 ? 0.6 : 1));
      }
    }

    // 旋律(CLASSIC 時は柔らかい三角波で控えめに)
    if (L >= 1) {
      const pos = (bar * STEPS_PER_BAR + s) % this.sweetMelodyLen;
      const note = this.sweetMelody.find((n) => n[0] === pos);
      if (note) {
        const m = this.tonicFor('sweet') + 12 + note[1];
        const dur = this.stepSec * note[2] * 0.92;
        const rel = Math.min(0.1, dur * 0.35);
        if (calmMode) {
          this.tone({ t, freq: mtof(m), type: 'triangle', dur, gain: 0.11, attack: 0.015, release: rel, cutoff: 3600, toDelay: true });
        } else if (this.sweetStyle.lead === 'bright') {
          const d2 = this.stepSec * note[2] * 0.96, r2 = Math.min(0.06, d2 * 0.35), a2 = Math.min(0.02, d2 * 0.25);
          for (const det of [-9, 0, 9]) this.tone({ t, freq: mtof(m), type: 'sawtooth', detune: det, dur: d2, gain: 0.044, attack: a2, release: r2, cutoff: 8200, toDelay: det === 0 });
          this.tone({ t, freq: mtof(m + 12), type: 'sawtooth', dur: d2, gain: 0.02, attack: a2, release: r2, cutoff: 9000 });
          this.tone({ t, freq: mtof(m), type: 'square', detune: 4, dur: d2, gain: 0.015, attack: a2, release: r2, cutoff: 4800 });
          if (this.sweetStyle.octaveDown) this.tone({ t, freq: mtof(m - 12), type: 'sawtooth', dur: d2, gain: 0.045, attack: a2, release: r2, cutoff: 2600 });
        } else if (this.sweetStyle.lead === 'supersaw') {
          for (const det of [-16, -5, 5, 16]) this.tone({ t, freq: mtof(m), type: 'sawtooth', detune: det, dur, gain: 0.05, attack: 0.005, release: rel, cutoff: 4500, toDelay: det === 5 });
        } else {
          this.tone({ t, freq: mtof(m), type: 'sawtooth', detune: -8, dur, gain: 0.07, attack: 0.006, release: rel, cutoff: 3000, toDelay: true });
          this.tone({ t, freq: mtof(m), type: 'sawtooth', detune: 8, dur, gain: 0.07, attack: 0.006, release: rel, cutoff: 3000 });
          this.tone({ t, freq: mtof(m), type: 'triangle', dur, gain: 0.095, attack: 0.006, release: rel, cutoff: 5000 });
        }
        if (!calmMode && !this.sweetStyle.octaveDown && L >= 4) {
          this.tone({ t, freq: mtof(m - 12), type: 'square', dur, gain: 0.045, attack: 0.008, release: rel, cutoff: 2400 });
        }
      }
    }
    if (!calmMode && L >= 3 && s % 4 === 1 && !this.melodyOnly) {
      const m = v[(3 - Math.floor(s / 4)) % v.length] + 24;
      this.tone({ t, freq: mtof(m), type: 'sine', dur: this.stepSec * 1.5, gain: 0.05, attack: 0.003, release: 0.09, cutoff: 8000, toDelay: true });
    }
  }

  pluck(t, freq, gain) {
    const ctx = this.ctx;
    const osc = ctx.createOscillator(); osc.type = 'sawtooth'; osc.frequency.value = freq;
    const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.Q.value = 1.2;
    f.frequency.setValueAtTime(4200, t); f.frequency.exponentialRampToValueAtTime(600, t + 0.16);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(gain, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t + this.stepSec * 1.6);
    osc.connect(f); f.connect(g); g.connect(this.lowpass);
    osc.start(t); osc.stop(t + this.stepSec * 1.7);
  }

  bass808(t, freq, dur, slide) {
    const ctx = this.ctx;
    const osc = ctx.createOscillator(); osc.type = 'sine';
    osc.frequency.setValueAtTime(freq * slide, t);
    if (slide !== 1) osc.frequency.exponentialRampToValueAtTime(freq, t + 0.06);
    const g = ctx.createGain();
    const hold = Math.max(0.015, dur - 0.06);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.48, t + 0.006);
    g.gain.setValueAtTime(0.48, t + hold); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(g); g.connect(this.bassShaper);
    osc.start(t); osc.stop(t + dur + 0.04);
  }

  // ---------- 1 曲目 dance ----------
  playBarDance(t, bar) {
    const chord = this.chordAt(bar);
    const barLen = this.stepSec * STEPS_PER_BAR;
    const ov = 0.35;
    for (const m of chord.notes) {
      for (const det of [-6, 6]) {
        this.tone({ t, freq: mtof(m), type: 'sawtooth', detune: det, dur: barLen + ov, gain: 0.065, attack: 0.25, release: 0.45, cutoff: 2200 });
        this.tone({ t, freq: mtof(m + 12), type: 'triangle', detune: det * 0.5, dur: barLen + ov, gain: 0.048, attack: 0.3, release: 0.45, cutoff: 4000 });
      }
    }
    if (this.fever && !(this.calm && this.calm.feverCalm)) {
      this.lowpass.frequency.cancelScheduledValues(t);
      this.lowpass.frequency.setTargetAtTime(3400, t, 0.03);
      this.lowpass.frequency.exponentialRampToValueAtTime(13500, t + barLen * 0.5);
      this.lowpass.frequency.exponentialRampToValueAtTime(4200, t + barLen);
    }
  }

  playStepDance(t, bar, s) {
    const chord = this.chordAt(bar);
    const L = this.layers;
    const onBeat = s % 4 === 0, offBeat = s % 4 === 2;

    if (s % 4 === 1 || (s % 8 === 6 && L >= 2) || (s % 8 === 3 && L === 1)) {
      const pool = this.penta.filter((m) => chord.notes.some((c) => (m - c) % 12 === 0)).concat(chord.notes.map((c) => c + 12));
      const m = pool[(bar * 7 + s * 3) % pool.length];
      this.tone({ t, freq: mtof(m), type: 'triangle', dur: 0.35, gain: 0.19, attack: 0.005, release: 0.28, cutoff: 5800 });
    }
    if (L === 1 && offBeat) this.hat(t, 0.03);

    if (L >= 2) {
      if (onBeat) this.kick(t);
      const wild = this.fever && !(this.calm && this.calm.feverCalm);
      if (wild || L >= 4 ? true : offBeat) this.hat(t, s % 4 === 2 ? 0.13 : 0.075, wild && s % 8 === 6);
      if (wild && (s === 4 || s === 12)) this.snare(t);
    }

    if (L >= 3 && s % 2 === 0) {
      const m = chord.root - 12 + (s === 10 || s === 14 ? 12 : 0);
      this.tone({ t, freq: mtof(m), type: 'sawtooth', dur: this.stepSec * 1.8, gain: 0.2, attack: 0.006, release: 0.08, cutoff: 550 + this.heat * 900 });
    }

    if (L >= 4) {
      const pattern = [0, 1, 2, 1, 0, 2, 1, 2];
      const notes = chord.notes.map((c) => c + 12 + (this.fever ? 12 : 0));
      const m = notes[pattern[s % 8]];
      const g = (s % 4 === 0 ? 0.12 : 0.085) * (this.fever ? 1.15 : 1);
      this.tone({ t, freq: mtof(m), type: 'square', dur: this.stepSec * 0.9, gain: g, attack: 0.004, release: 0.06, cutoff: 3500, toDelay: true });
    }
  }

  // ---------- 楽器 ----------
  tone({ t, freq, type, detune = 0, dur, gain, attack, release, cutoff, toDelay = false, bus = null }) {
    const ctx = this.ctx;
    const safeDur = Math.max(0.02, dur);
    const atk = Math.min(attack, safeDur * 0.4);
    const rel = Math.min(release, Math.max(0.008, safeDur - atk));
    const holdEnd = Math.max(atk + 0.001, safeDur - rel);
    const osc = ctx.createOscillator(); osc.type = type; osc.frequency.value = freq; osc.detune.value = detune;
    const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = cutoff;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t + atk);
    g.gain.setValueAtTime(Math.max(0.0002, gain), t + holdEnd);
    g.gain.exponentialRampToValueAtTime(0.0001, t + safeDur);
    osc.connect(f); f.connect(g); g.connect(bus ?? this.lowpass);
    if (toDelay) g.connect(this.delay);
    osc.start(t); osc.stop(t + safeDur + 0.04);
  }

  kick(t, tight = false) {
    const ctx = this.ctx;
    const osc = ctx.createOscillator(); osc.type = 'sine';
    osc.frequency.setValueAtTime(tight ? 165 : 148, t); osc.frequency.exponentialRampToValueAtTime(tight ? 48 : 42, t + (tight ? 0.06 : 0.12));
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(tight ? 0.95 : 0.85, t + 0.003);
    g.gain.exponentialRampToValueAtTime(0.0001, t + (tight ? 0.14 : 0.3));
    osc.connect(g); g.connect(this.drumBus);
    osc.start(t); osc.stop(t + (tight ? 0.16 : 0.33));
    if (this.fever && !(this.calm && this.calm.feverCalm)) {
      this.pump.gain.cancelScheduledValues(t);
      this.pump.gain.setValueAtTime(1, t);
      this.pump.gain.linearRampToValueAtTime(0.58, t + 0.008);
      this.pump.gain.linearRampToValueAtTime(1, t + this.stepSec * 3);
    }
  }

  hat(t, gain, open = false) {
    const ctx = this.ctx;
    const src = ctx.createBufferSource(); src.buffer = this.noise;
    const f = ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 7000;
    const g = ctx.createGain();
    const dur = open ? 0.22 : 0.05;
    g.gain.setValueAtTime(gain, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f); f.connect(g); g.connect(this.drumBus);
    src.start(t); src.stop(t + dur + 0.02);
  }

  clap(t) {
    const ctx = this.ctx;
    for (const [dt, g0, dur] of [[0, 0.4, 0.012], [0.011, 0.36, 0.012], [0.022, 0.44, 0.03], [0.03, 0.16, 0.13]]) {
      const src = ctx.createBufferSource(); src.buffer = this.noise;
      const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 2200; f.Q.value = 0.9;
      const g = ctx.createGain();
      g.gain.setValueAtTime(g0, t + dt); g.gain.exponentialRampToValueAtTime(0.0001, t + dt + dur);
      src.connect(f); f.connect(g); g.connect(this.drumBus);
      src.start(t + dt); src.stop(t + dt + dur + 0.02);
    }
  }

  snare(t) {
    const ctx = this.ctx;
    const src = ctx.createBufferSource(); src.buffer = this.noise;
    const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 1800; f.Q.value = 0.7;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.46, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.17);
    src.connect(f); f.connect(g); g.connect(this.drumBus);
    src.start(t); src.stop(t + 0.19);
    const osc = ctx.createOscillator(); osc.type = 'triangle';
    osc.frequency.setValueAtTime(220, t); osc.frequency.exponentialRampToValueAtTime(120, t + 0.1);
    const g2 = ctx.createGain(); g2.gain.setValueAtTime(0.36, t); g2.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
    osc.connect(g2); g2.connect(this.drumBus); osc.start(t); osc.stop(t + 0.15);
  }
}
