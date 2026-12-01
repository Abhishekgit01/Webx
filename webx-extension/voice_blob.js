/* Webx Voice-Reactive 3D-Projected Emerald Liquid Glass Blob (Pure Canvas 2D, Zero WebGL). */
(() => {
  "use strict";
  if (typeof window === "undefined" || window.WebxVoiceBlob) return;

  const CORE_POINTS = 64;
  const PARTICLE_COUNT = 90;
  const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

  function buildFibonacciSphere(count) {
    const pts = [];
    for (let i = 0; i < count; i += 1) {
      const y = 1 - (i / Math.max(1, count - 1)) * 2;
      const r = Math.sqrt(Math.max(0, 1 - y * y));
      const theta = GOLDEN_ANGLE * i;
      pts.push({
        x: Math.cos(theta) * r,
        y,
        z: Math.sin(theta) * r,
        phase: (i * 0.37) % (Math.PI * 2),
      });
    }
    return pts;
  }

  class WebxVoiceBlob {
    constructor(canvas, opts = {}) {
      this.canvas = canvas;
      this.size = Number(opts.size || 76);
      this.mode = String(opts.mode || "idle");
      this.ctx = canvas ? canvas.getContext("2d") : null;
      this.particles = buildFibonacciSphere(PARTICLE_COUNT);
      this.rafId = 0;
      this.running = false;
      this.currentLevel = 0;
      this.targetLevel = 0;
      this.lastLevelAt = 0;
      this.interruptAt = 0;
      this.startTime = performance.now();
      this.reducedMotion = Boolean(
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches
      );
      this._resize();
      if (this.mode === "idle" && this.ctx) {
        this._drawFrame(this.startTime);
      }
    }

    _resize() {
      if (!this.canvas || !this.ctx) return;
      const dpr = Math.min(3, Math.max(1, window.devicePixelRatio || 1));
      this.canvas.width = Math.round(this.size * dpr);
      this.canvas.height = Math.round(this.size * dpr);
      this.canvas.style.width = `${this.size}px`;
      this.canvas.style.height = `${this.size}px`;
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    setState(mode) {
      const next = String(mode || "idle");
      this.mode = next;
      if (next === "idle") {
        this.stop();
        return;
      }
      this.start();
    }

    setLevel(level) {
      const val = Number(level);
      if (Number.isFinite(val)) {
        this.targetLevel = Math.max(0, Math.min(1, val));
        this.lastLevelAt = performance.now();
      }
    }

    triggerInterrupt() {
      this.interruptAt = performance.now();
      if (!this.running) this.start();
    }

    start() {
      if (!this.ctx) return;
      if (this.reducedMotion) {
        this._drawFrame(performance.now());
        return;
      }
      if (this.running) return;
      this.running = true;
      const loop = (now) => {
        if (!this.running) return;
        this._drawFrame(now);
        this.rafId = requestAnimationFrame(loop);
      };
      this.rafId = requestAnimationFrame(loop);
    }

    stop() {
      this.running = false;
      if (this.rafId) {
        cancelAnimationFrame(this.rafId);
        this.rafId = 0;
      }
      this.currentLevel = 0;
      this.targetLevel = 0;
      if (this.ctx) {
        this.ctx.clearRect(0, 0, this.size, this.size);
        if (this.mode === "idle") {
          this._drawFrame(this.startTime);
        }
      }
    }

    _drawFrame(now) {
      const ctx = this.ctx;
      if (!ctx) return;
      const s = this.size;
      const cx = s / 2;
      const cy = s / 2;
      const t = (now - this.startTime) * 0.001;

      // Fallback smooth wave if no live AnalyserNode level received in last 220ms
      let desired = this.targetLevel;
      if (now - this.lastLevelAt > 220) {
        if (this.mode === "listening") {
          desired = 0.22 + 0.14 * Math.sin(t * 3.4);
        } else if (this.mode === "speaking") {
          desired = 0.28 + 0.18 * Math.sin(t * 4.8) * Math.cos(t * 1.7);
        } else if (this.mode === "thinking") {
          desired = 0.12 + 0.06 * Math.sin(t * 5.0);
        } else {
          desired = 0.06;
        }
      }
      this.currentLevel += (desired - this.currentLevel) * 0.18;
      const lv = this.currentLevel;

      ctx.clearRect(0, 0, s, s);

      // 1. Subtle ambient emerald backdrop glow
      const baseR = s * 0.27;
      const glowR = baseR * (1.55 + lv * 0.35);
      const bgGlow = ctx.createRadialGradient(cx, cy, baseR * 0.2, cx, cy, glowR);
      bgGlow.addColorStop(0, "rgba(16, 185, 129, 0.36)");
      bgGlow.addColorStop(0.65, "rgba(5, 150, 105, 0.12)");
      bgGlow.addColorStop(1, "rgba(5, 150, 105, 0)");
      ctx.fillStyle = bgGlow;
      ctx.beginPath();
      ctx.arc(cx, cy, glowR, 0, Math.PI * 2);
      ctx.fill();

      // 2. Inner Liquid Glass Core (64-point polar spline)
      const coreR = baseR * (this.mode === "thinking" ? 0.88 + 0.05 * Math.sin(t * 4.2) : 0.92 + lv * 0.28);
      const dispAmp = baseR * (this.mode === "thinking" ? 0.04 : 0.07 + lv * 0.14);
      const pts = [];
      for (let i = 0; i < CORE_POINTS; i += 1) {
        const a = (i / CORE_POINTS) * Math.PI * 2;
        const w1 = Math.sin(3 * a + t * 2.2) * 0.5;
        const w2 = Math.sin(5 * a - t * 1.7) * 0.32;
        const w3 = Math.cos(2 * a + t * 1.3) * 0.28;
        const r = coreR + dispAmp * (w1 + w2 + w3);
        pts.push({ x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r });
      }

      ctx.save();
      ctx.beginPath();
      for (let i = 0; i < CORE_POINTS; i += 1) {
        const p0 = pts[i];
        const p1 = pts[(i + 1) % CORE_POINTS];
        const mx = (p0.x + p1.x) * 0.5;
        const my = (p0.y + p1.y) * 0.5;
        if (i === 0) {
          const pLast = pts[CORE_POINTS - 1];
          ctx.moveTo((pLast.x + p0.x) * 0.5, (pLast.y + p0.y) * 0.5);
        }
        ctx.quadraticCurveTo(p0.x, p0.y, mx, my);
      }
      ctx.closePath();

      const coreGrad = ctx.createRadialGradient(
        cx - coreR * 0.28,
        cy - coreR * 0.28,
        coreR * 0.1,
        cx,
        cy,
        coreR * 1.15
      );
      if (this.mode === "speaking") {
        coreGrad.addColorStop(0, "#6ee7b7");
        coreGrad.addColorStop(0.45, "#10b981");
        coreGrad.addColorStop(1, "#0d9488");
      } else {
        coreGrad.addColorStop(0, "#34d399");
        coreGrad.addColorStop(0.5, "#10b981");
        coreGrad.addColorStop(1, "#059669");
      }
      ctx.fillStyle = coreGrad;
      ctx.fill();

      // Top-left Liquid Glass specular highlight
      ctx.clip();
      const specGrad = ctx.createRadialGradient(
        cx - coreR * 0.36,
        cy - coreR * 0.38,
        1,
        cx - coreR * 0.25,
        cy - coreR * 0.25,
        coreR * 0.72
      );
      specGrad.addColorStop(0, "rgba(255, 255, 255, 0.52)");
      specGrad.addColorStop(0.6, "rgba(255, 255, 255, 0.10)");
      specGrad.addColorStop(1, "rgba(255, 255, 255, 0)");
      ctx.fillStyle = specGrad;
      ctx.fillRect(cx - coreR * 1.4, cy - coreR * 1.4, coreR * 2.8, coreR * 2.8);
      ctx.restore();

      // 3. Outer 3D-Projected Particle Halo (90 Fibonacci sphere points)
      const rotSpeed = this.mode === "thinking" ? 2.4 : (this.mode === "speaking" ? 1.15 : 0.85);
      const ry = t * rotSpeed;
      const rx = t * (rotSpeed * 0.48);
      const cosY = Math.cos(ry);
      const sinY = Math.sin(ry);
      const cosX = Math.cos(rx);
      const sinX = Math.sin(rx);
      const haloR = s * (this.mode === "thinking" ? 0.33 : 0.37 + lv * 0.08);
      const projected = [];

      for (let i = 0; i < this.particles.length; i += 1) {
        const p = this.particles[i];
        // Rotate Y then X
        const x1 = p.x * cosY - p.z * sinY;
        const z1 = p.x * sinY + p.z * cosY;
        const y2 = p.y * cosX - z1 * sinX;
        const z2 = p.y * sinX + z1 * cosX;
        const radial = haloR * (1 + 0.06 * Math.sin(t * 2.6 + p.phase) * (0.4 + lv));
        const depth = (z2 + 1) * 0.5; // 0 (back) .. 1 (front)
        projected.push({
          x: cx + x1 * radial,
          y: cy + y2 * radial,
          z: z2,
          r: Math.max(0.7, (s / 76) * (0.85 + depth * 1.35)),
          alpha: 0.16 + depth * 0.78,
        });
      }

      projected.sort((a, b) => a.z - b.z);
      for (let i = 0; i < projected.length; i += 1) {
        const pt = projected[i];
        ctx.fillStyle = this.mode === "speaking"
          ? `rgba(110, 231, 183, ${pt.alpha.toFixed(2)})`
          : `rgba(52, 211, 153, ${pt.alpha.toFixed(2)})`;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, pt.r, 0, Math.PI * 2);
        ctx.fill();
      }

      // 4. Outward 200ms emerald interrupt flash ring
      if (this.interruptAt) {
        const age = now - this.interruptAt;
        if (age >= 0 && age < 220) {
          const prog = age / 220;
          const ringR = baseR * (1.0 + prog * 0.85);
          ctx.strokeStyle = `rgba(52, 211, 153, ${(1 - prog).toFixed(2)})`;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
          ctx.stroke();
        } else if (age >= 220) {
          this.interruptAt = 0;
        }
      }
    }
  }

  window.WebxVoiceBlob = WebxVoiceBlob;
})();
