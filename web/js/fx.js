// 演出(全画面 Canvas に粒子・光の線・浮き文字を描く)。
// 描画対象があるときだけ rAF を回すオンデマンド方式で省電力化する。

export const PALETTE = {
  blue: '#5b8ff9', green: '#3ecf8e', amber: '#f5a623', rose: '#f06292', red: '#ef4444', purple: '#a78bfa', white: '#dde1ec',
};

export function heatColor(heat) {
  const stops = [
    [0.0, [91, 143, 249]],
    [0.4, [245, 166, 35]],
    [0.75, [240, 98, 146]],
    [1.0, [239, 68, 68]],
  ];
  const t = Math.max(0, Math.min(1, heat));
  for (let k = 1; k < stops.length; k++) {
    const [t0, c0] = stops[k - 1], [t1, c1] = stops[k];
    if (t <= t1) {
      const u = (t - t0) / (t1 - t0);
      const c = c0.map((v, i) => Math.round(v + (c1[i] - v) * u));
      return `rgb(${c[0]},${c[1]},${c[2]})`;
    }
  }
  return 'rgb(239,68,68)';
}

export class FX {
  constructor(canvas, config) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.cfg = config;
    this.particles = [];
    this.floats = [];
    this.lines = [];
    this.sweeps = [];
    this.rings = [];
    this.flies = [];
    this.frozenUntil = 0;
    this.calm = false;
    this.light = false;
    this._running = false;
    this._shakeIds = new WeakMap();
    this.last = performance.now();
    this.resize();
    addEventListener('resize', () => this.resize());
  }

  resize() {
    const dpr = Math.min(2, devicePixelRatio || 1);
    this.canvas.width = Math.floor(innerWidth * dpr);
    this.canvas.height = Math.floor(innerHeight * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  setCalm(on) { this.calm = !!on; }
  setLight(on) { this.light = !!on; }

  _wake() {
    if (this._running) return;
    this._running = true;
    this.last = performance.now();
    requestAnimationFrame((t) => this.loop(t));
  }

  _hasWork() {
    return this.particles.length > 0 || this.floats.length > 0 || this.lines.length > 0
      || this.sweeps.length > 0 || this.rings.length > 0 || this.flies.length > 0 || this.flashColor !== undefined;
  }

  // ---------- 発生 ----------
  burst(x, y, { color = PALETTE.blue, count = 18, power = 1, size = 3, spread = Math.PI * 2, angle = 0 } = {}) {
    const room = this.cfg.maxParticles - this.particles.length;
    count = Math.max(0, Math.min(count, room));
    for (let k = 0; k < count; k++) {
      const a = angle + (Math.random() - 0.5) * spread;
      const sp = (120 + Math.random() * 260) * power;
      this.particles.push({
        x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 60 * power,
        life: 0.5 + Math.random() * 0.5, age: 0, size: size * (0.6 + Math.random() * 0.8),
        color, gravity: 520, drag: 0.9, shape: Math.random() < 0.3 ? 'rect' : 'dot',
        spin: (Math.random() - 0.5) * 12, rot: Math.random() * Math.PI,
      });
    }
    if (count > 0) this._wake();
  }

  embers(count = 4, colors = [PALETTE.rose, PALETTE.amber, PALETTE.purple]) {
    const room = this.cfg.maxParticles - this.particles.length;
    count = Math.max(0, Math.min(count, room));
    for (let k = 0; k < count; k++) {
      this.particles.push({
        x: Math.random() * innerWidth, y: innerHeight + 4,
        vx: (Math.random() - 0.5) * 40, vy: -(90 + Math.random() * 160),
        life: 1.6 + Math.random() * 1.2, age: 0, size: 1.5 + Math.random() * 2,
        color: colors[Math.floor(Math.random() * colors.length)], gravity: -30, drag: 0.995,
        shape: 'dot', spin: 0, rot: 0,
      });
    }
    if (count > 0) this._wake();
  }

  sparks(x, y, color, count = 10) {
    this.burst(x, y, { color, count, power: 0.6, size: 2 });
  }

  trail(x1, y1, x2, y2, color = PALETTE.blue, count = 14) {
    const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len, ny = dx / len;
    const room = this.cfg.maxParticles - this.particles.length;
    count = Math.max(0, Math.min(count, room));
    for (let k = 0; k < count; k++) {
      const u = (k + 0.5) / count, side = Math.random() < 0.5 ? -1 : 1;
      const sp = 40 + Math.random() * 90;
      this.particles.push({
        x: x1 + dx * u, y: y1 + dy * u, vx: nx * side * sp + dx / len * 30, vy: ny * side * sp + dy / len * 30,
        life: 0.35 + Math.random() * 0.3, age: 0, size: 1.5 + Math.random() * 1.5,
        color, gravity: 200, drag: 0.92, shape: 'dot', spin: 0, rot: 0,
      });
    }
    if (count > 0) this._wake();
  }

  flashLine(x1, y1, x2, y2, color = PALETTE.blue, width = 3) {
    this.lines.push({ x1, y1, x2, y2, color, width, life: 0.35, age: 0 });
    this._wake();
  }

  floatText(x, y, text, { color = PALETTE.white, size = 18, dy = -70, life = 0.9 } = {}) {
    this.floats.push({ x, y, text, color, size, vy: dy, life, age: 0 });
    this._wake();
  }

  rowSweep(y, height, color = PALETTE.amber) {
    this.sweeps.push({ y, height, color, life: 0.45, age: 0 });
    this._wake();
  }

  ring(x, y, color = PALETTE.blue, radius = 60) {
    this.rings.push({ x, y, color, radius, life: 0.5, age: 0 });
    this._wake();
  }

  fireworks(count = 6) {
    const colors = [PALETTE.blue, PALETTE.green, PALETTE.amber, PALETTE.rose, PALETTE.purple];
    for (let k = 0; k < count; k++) {
      setTimeout(() => {
        const x = innerWidth * (0.15 + Math.random() * 0.7);
        const y = innerHeight * (0.2 + Math.random() * 0.4);
        const color = colors[k % colors.length];
        this.burst(x, y, { color, count: 60, power: 1.35, size: 3 });
        this.ring(x, y, color, 88);
      }, k * 210);
    }
  }

  freeze(ms) {
    if (this.calm) return;
    this.frozenUntil = Math.max(this.frozenUntil, performance.now() + ms);
  }

  flyText(x, y, tx, ty, text, { color = PALETTE.white, size = 16, dur = 0.45, delay = 0 } = {}) {
    this.flies.push({ x, y, tx, ty, text, color, size, dur, age: -delay });
    this._wake();
  }

  // 多重起動されても古い shake が新しい shake を途中でクリアしないよう ID 管理する
  shake(el, intensity = 3, duration = 220) {
    if (!el || this.calm) return;
    if (globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const id = (this._shakeIds.get(el) ?? 0) + 1;
    this._shakeIds.set(el, id);
    const start = performance.now();
    const tick = (t) => {
      if (this._shakeIds.get(el) !== id) return;
      const u = (t - start) / duration;
      if (u >= 1) { el.style.transform = ''; return; }
      const k = intensity * (1 - u);
      el.style.transform = `translate(${(Math.random() - 0.5) * 2 * k}px, ${(Math.random() - 0.5) * 2 * k}px)`;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  flash(color = 'rgba(255,255,255,0.18)') {
    if (this.calm) return;
    if (globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    this.flashColor = color; this.flashAge = 0;
    this._wake();
  }

  // ---------- 毎フレーム ----------
  loop(t) {
    const dt = Math.min(0.05, Math.max(0.001, (t - this.last) / 1000));
    this.last = t;
    this.update(dt);
    this.draw();
    if (this._hasWork() || performance.now() < this.frozenUntil) {
      requestAnimationFrame((tt) => this.loop(tt));
    } else {
      this._running = false;
    }
  }

  update(dt) {
    if (performance.now() < this.frozenUntil) return;
    for (const f of this.flies) f.age += dt;
    this.flies = this.flies.filter((f) => f.age < f.dur);
    for (const p of this.particles) {
      p.age += dt;
      p.vy += p.gravity * dt;
      p.vx *= Math.pow(p.drag, dt * 60);
      p.vy *= Math.pow(p.drag, dt * 60);
      p.x += p.vx * dt; p.y += p.vy * dt;
      p.rot += p.spin * dt;
    }
    this.particles = this.particles.filter((p) => p.age < p.life);
    const floatDrag = Math.pow(0.97, dt * 60);
    for (const f of this.floats) { f.age += dt; f.y += f.vy * dt; f.vy *= floatDrag; }
    this.floats = this.floats.filter((f) => f.age < f.life);
    for (const l of this.lines) l.age += dt;
    this.lines = this.lines.filter((l) => l.age < l.life);
    for (const s of this.sweeps) s.age += dt;
    this.sweeps = this.sweeps.filter((s) => s.age < s.life);
    for (const r of this.rings) r.age += dt;
    this.rings = this.rings.filter((r) => r.age < r.life);
    if (this.flashColor !== undefined) { this.flashAge += dt; if (this.flashAge > 0.18) this.flashColor = undefined; }
  }

  _colorForTheme(c) {
    if (!this.light) return c;
    if (c === PALETTE.white) return '#1f232c';
    return c;
  }

  draw() {
    const ctx = this.ctx;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.restore();

    if (this.flashColor) {
      ctx.globalAlpha = 1 - this.flashAge / 0.18;
      ctx.fillStyle = this.flashColor;
      ctx.fillRect(0, 0, innerWidth, innerHeight);
      ctx.globalAlpha = 1;
    }

    ctx.globalCompositeOperation = this.light ? 'source-over' : 'lighter';
    for (const s of this.sweeps) {
      const u = s.age / s.life;
      ctx.globalAlpha = (1 - u) * (this.light ? 0.35 : 0.55);
      const g = ctx.createLinearGradient(0, 0, innerWidth, 0);
      g.addColorStop(0, 'transparent'); g.addColorStop(Math.min(1, u * 1.2), this._colorForTheme(s.color)); g.addColorStop(1, 'transparent');
      ctx.fillStyle = g;
      ctx.fillRect(0, s.y, innerWidth, s.height);
    }
    // shadowBlur の代わりに 2 重ストロークで軽量に発光表現
    for (const l of this.lines) {
      const u = l.age / l.life;
      const col = this._colorForTheme(l.color);
      ctx.lineCap = 'round';
      ctx.strokeStyle = col;
      ctx.globalAlpha = (1 - u) * 0.28;
      ctx.lineWidth = l.width * 2.4 * (1 - u * 0.4);
      ctx.beginPath(); ctx.moveTo(l.x1, l.y1); ctx.lineTo(l.x2, l.y2); ctx.stroke();
      ctx.globalAlpha = 1 - u;
      ctx.lineWidth = l.width * (1 - u * 0.5);
      ctx.beginPath(); ctx.moveTo(l.x1, l.y1); ctx.lineTo(l.x2, l.y2); ctx.stroke();
    }
    for (const r of this.rings) {
      const u = r.age / r.life;
      ctx.globalAlpha = (1 - u) * 0.8;
      ctx.strokeStyle = this._colorForTheme(r.color); ctx.lineWidth = 3 * (1 - u) + 0.5;
      ctx.beginPath(); ctx.arc(r.x, r.y, r.radius * (0.2 + u * 0.8), 0, Math.PI * 2); ctx.stroke();
    }
    for (const p of this.particles) {
      const u = p.age / p.life;
      ctx.globalAlpha = 1 - u * u;
      ctx.fillStyle = this._colorForTheme(p.color);
      if (p.shape === 'rect') {
        ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot);
        ctx.fillRect(-p.size, -p.size * 0.5, p.size * 2, p.size);
        ctx.restore();
      } else {
        ctx.beginPath(); ctx.arc(p.x, p.y, p.size * (1 - u * 0.5), 0, Math.PI * 2); ctx.fill();
      }
    }
    ctx.globalCompositeOperation = 'source-over';
    const shadow = this.light ? 'rgba(255,255,255,0.85)' : 'rgba(12,13,17,0.9)';
    for (const f of this.flies) {
      if (f.age < 0) continue;
      const u = f.age / f.dur, e = u * u * (3 - 2 * u);
      const x = f.x + (f.tx - f.x) * e, y = f.y + (f.ty - f.y) * e - Math.sin(u * Math.PI) * 30;
      ctx.globalAlpha = 1 - u * 0.3;
      ctx.font = `500 ${f.size * (1 - u * 0.4)}px "DM Mono", monospace`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillStyle = shadow; ctx.fillText(f.text, x + 1, y + 1);
      ctx.fillStyle = this._colorForTheme(f.color); ctx.fillText(f.text, x, y);
    }
    for (const f of this.floats) {
      const u = f.age / f.life;
      ctx.globalAlpha = u < 0.7 ? 1 : 1 - (u - 0.7) / 0.3;
      ctx.font = `500 ${f.size}px "DM Mono", monospace`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillStyle = shadow;
      ctx.fillText(f.text, f.x + 1, f.y + 2);
      ctx.fillStyle = this._colorForTheme(f.color);
      ctx.fillText(f.text, f.x, f.y);
    }
    ctx.globalAlpha = 1;
  }
}
