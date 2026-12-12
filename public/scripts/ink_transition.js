/*
 * InkWashTransition v2 — 一硯之地
 * A restrained Chinese ink-wash scene for the "水墨入畫" theme.
 *
 * Design notes
 * ------------
 * 1. The scene is generated once into an offscreen "plate" (transparent
 *    background). The plate is the single source of truth: the transition,
 *    the ambient background and the reduced-motion still all draw from it,
 *    so the last frame of the transition is pixel-identical to the ambient
 *    state. Nothing pops when the transition ends.
 * 2. The scene reads as ink because of the physics cues, not because of
 *    blur: a wet edge (pigment accumulates where the wash stopped), dry
 *    brush strokes (皴) inside the mass, absorption halo outside the ridge,
 *    and mist that dissolves each range into the paper (留白).
 * 3. The enter transition is a single wash spreading from the click point:
 *    an irregular, fibrous frontier with a damp rim, carrying the paper
 *    with it. Once the wash covers the viewport the page is already the ink
 *    theme underneath, then the wash dries (paper alpha → 0) so the text
 *    emerges out of the mist instead of popping in.
 * 4. Total duration is short (≈1.25s enter, ≈0.55s exit) and the canvas is
 *    pointer-events:none, so it never feels like an intro movie.
 *
 * API (compatible with the previous engine):
 *   const ink = new InkWashTransition({ canvas, zIndex, onComplete });
 *   ink.start({ x, y });     // x/y in CSS px, click origin
 *   ink.showFinal();         // returning visitor: draw the ambient plate
 *   ink.fade();              // leave the ink theme
 *   ink.reset();
 *   ink.destroy();
 */
(function (global) {
  'use strict';

  const TAU = Math.PI * 2;
  const clamp = (v, min = 0, max = 1) => (v < min ? min : v > max ? max : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const smoothstep = (a, b, x) => {
    const t = clamp((x - a) / (b - a));
    return t * t * (3 - 2 * t);
  };
  const easeOutQuint = (t) => 1 - Math.pow(1 - clamp(t), 5);
  const easeInOutSine = (t) => -(Math.cos(Math.PI * clamp(t)) - 1) / 2;

  // ---- deterministic noise -------------------------------------------------

  function hash2(x, y) {
    let n = Math.imul(x, 374761393) ^ Math.imul(y, 668265263);
    n = Math.imul(n ^ (n >>> 13), 1274126177);
    return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
  }

  function noise2(x, y) {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const xf = x - xi;
    const yf = y - yi;
    const u = xf * xf * (3 - 2 * xf);
    const v = yf * yf * (3 - 2 * yf);
    const a = hash2(xi, yi);
    const b = hash2(xi + 1, yi);
    const c = hash2(xi, yi + 1);
    const d = hash2(xi + 1, yi + 1);
    return lerp(lerp(a, b, u), lerp(c, d, u), v);
  }

  function fbm2(x, y, octaves = 4, gain = 0.5, lacunarity = 2) {
    let sum = 0;
    let amp = 0.5;
    let norm = 0;
    let fx = x;
    let fy = y;
    for (let i = 0; i < octaves; i++) {
      sum += amp * noise2(fx, fy);
      norm += amp;
      fx *= lacunarity;
      fy *= lacunarity;
      amp *= gain;
    }
    return sum / (norm || 1);
  }

  function seededRandom(seed) {
    let state = seed >>> 0;
    return function () {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // Midpoint displacement: a 1/f profile, normalised to [-1, 1]. A ridge built
  // from gaussians only ever looks like a wave; this gives it crags.
  function fractalRidge(seed, n = 1024) {
    const rnd = seededRandom(seed * 7919 + 13);
    const arr = new Float64Array(n + 1);
    let amp = 1;
    for (let step = n; step > 1; step >>= 1) {
      const half = step >> 1;
      for (let i = half; i < n; i += step) {
        arr[i] = (arr[i - half] + arr[i + half]) / 2 + (rnd() * 2 - 1) * amp;
      }
      amp *= 0.56;
    }
    let min = Infinity;
    let max = -Infinity;
    for (let i = 0; i < arr.length; i++) {
      if (arr[i] < min) min = arr[i];
      if (arr[i] > max) max = arr[i];
    }
    // Smooth away the sawtooth that pure midpoint displacement leaves.
    for (let pass = 0; pass < 2; pass++) {
      const src = arr.slice();
      for (let i = 1; i < n; i++) arr[i] = src[i - 1] * 0.25 + src[i] * 0.5 + src[i + 1] * 0.25;
    }
    const mid = (min + max) / 2;
    const scale = 2 / Math.max(1e-6, max - min);
    for (let i = 0; i < arr.length; i++) arr[i] = (arr[i] - mid) * scale;
    return arr;
  }

  // ---- palette -------------------------------------------------------------

  const PAPER = { r: 243, g: 240, b: 231 }; // --ink-bg
  const INK = { r: 43, g: 45, b: 40 };
  const ink = (a) => `rgba(${INK.r}, ${INK.g}, ${INK.b}, ${a})`;
  const paper = (a) => `rgba(${PAPER.r}, ${PAPER.g}, ${PAPER.b}, ${a})`;

  // Mountain ranges: each range is a base line plus asymmetric peaks.
  // Peak tuple: [centerX(0..1), amplitude(0..1 of height), sigma(0..1 of width), skew]
  // skew > 1 makes the left flank steeper than the right one, the way a real
  // mountain profile leans; a symmetric gaussian reads as fog, not rock.
  const RANGES = [
    {
      base: 0.56,
      alpha: 0.14,
      detail: 0.026,
      roughness: 0.006,
      peaks: [
        [0.1, 0.05, 0.1, 1.7],
        [0.33, 0.075, 0.07, 2.1],
        [0.6, 0.04, 0.12, 1.4],
        [0.86, 0.06, 0.085, 1.8],
      ],
      seed: 11,
    },
    {
      base: 0.75,
      alpha: 0.3,
      detail: 0.032,
      roughness: 0.008,
      peaks: [
        [0.07, 0.07, 0.12, 1.6],
        [0.28, 0.13, 0.06, 2.3],
        [0.5, 0.05, 0.11, 1.4],
        [0.74, 0.15, 0.055, 2.2],
        [0.93, 0.09, 0.075, 1.7],
      ],
      seed: 29,
    },
    {
      base: 0.99,
      alpha: 0.52,
      detail: 0.038,
      roughness: 0.01,
      peaks: [
        [0.12, 0.08, 0.14, 1.5],
        [0.34, 0.17, 0.07, 2.4],
        [0.6, 0.06, 0.12, 1.35],
        [0.84, 0.2, 0.06, 2.2],
      ],
      seed: 47,
    },
  ];  class InkWashTransition {
    constructor(options = {}) {
      this.options = options;
      this.canvas = options.canvas || document.createElement('canvas');
      this.ownsCanvas = !options.canvas;
      this.canvas.classList.add('ink-wash-transition-canvas');
      Object.assign(this.canvas.style, {
        position: 'fixed',
        inset: '0',
        width: '100vw',
        height: '100vh',
        display: 'block',
        pointerEvents: 'none',
        zIndex: String(options.zIndex == null ? 0 : options.zIndex),
      });
      if (this.ownsCanvas) document.body.appendChild(this.canvas);
      this.ctx = this.canvas.getContext('2d', { alpha: true, desynchronized: true });

      this.running = false;
      this.showingFinal = false;
      this.raf = 0;
      this.startTime = 0;
      this.phase = 'idle';
      this.width = 1;
      this.height = 1;
      this.dpr = 1;
      this.origin = { x: 0.5, y: 0.5 };
      this.wash = 1;
      this.inkAlpha = 1;
      this.veil = 0;
      this.mode = 'enter';
      this.plate = null;
      this._fractalCache = Object.create(null);
      this.reducedMotion = !!(
        global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches
      );
      this._resizeHandler = () => this.resize();
      global.addEventListener('resize', this._resizeHandler, { passive: true });
      this.resize();
      this._boundFrame = (t) => this._frame(t);
    }

    // ---- geometry ----------------------------------------------------------

    resize() {
      const rect = global.visualViewport
        ? { width: global.visualViewport.width, height: global.visualViewport.height }
        : { width: global.innerWidth, height: global.innerHeight };
      this.width = Math.max(1, Math.round(rect.width));
      this.height = Math.max(1, Math.round(rect.height));
      this.dpr = Math.min(global.devicePixelRatio || 1, 2);
      // Peaks are measured against this span so a phone keeps a landscape
      // silhouette instead of turning every range into a spike, and the wash
      // runs lighter on narrow screens where it sits under the text column.
      this.spanW = Math.max(this.width, this.height * 1.55);
      this.tone = this.width < 720 ? 0.62 : 1;
      this.canvas.width = Math.round(this.width * this.dpr);
      this.canvas.height = Math.round(this.height * this.dpr);
      this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      this.plate = this._buildPlate();
      if (this.showingFinal) this._drawPlate(this.ctx, 0);
      else if (!this.running) this.ctx.clearRect(0, 0, this.width, this.height);
    }

    _ridgeY(px, range) {
      const w = this.width;
      const h = this.height;
      let y = range.base * h;
      for (const [cx, amp, sigma, skew = 1.6] of range.peaks) {
        const dx = px - cx * w;
        const s = sigma * this.spanW * (dx < 0 ? 1 / Math.sqrt(skew) : Math.sqrt(skew));
        const d = Math.abs(dx) / s;
        y -= amp * h * Math.exp(-Math.pow(d, 1.45));
      }
      // Fractal detail: without it a ridge is just a sine wave. Midpoint
      // displacement gives crags and shoulders at every scale.
      const detail = this._fractalAt(range, px / w);
      const rough = (fbm2((px / w) * 9, range.seed, 3) - 0.5) * 2 * range.roughness * h;
      return y + rough + detail * range.detail * h;
    }

    _fractalAt(range, u) {
      const arr = this._fractalCache[range.seed] || (this._fractalCache[range.seed] = fractalRidge(range.seed, 1024));
      const n = arr.length - 1;
      const p = clamp(u, 0, 1) * n;
      const i = Math.floor(p);
      const f = p - i;
      const a = arr[i];
      const b = arr[Math.min(n, i + 1)];
      return a + (b - a) * f;
    }
    _buildPlate() {
      const w = this.width;
      const h = this.height;
      const dpr = this.dpr;
      const plate = document.createElement('canvas');
      plate.width = Math.round(w * dpr);
      plate.height = Math.round(h * dpr);
      const g = plate.getContext('2d');
      g.setTransform(dpr, 0, 0, dpr, 0, 0);

      const layer = document.createElement('canvas');
      layer.width = Math.round(w * dpr);
      layer.height = Math.round(h * dpr);
      const lc = layer.getContext('2d');

      // On narrow screens the prose column covers most of the width, so the
      // ranges sit lower and lighter: the painting is a ground, not a backdrop.
      const narrow = w < 720;
      const ranges = narrow
        ? RANGES.slice(1).map((r) => ({ ...r, base: Math.min(1.02, r.base + 0.12), alpha: r.alpha * 0.62 }))
        : RANGES;

      for (const range of ranges) {
        lc.setTransform(1, 0, 0, 1, 0, 0);
        lc.clearRect(0, 0, layer.width, layer.height);
        lc.setTransform(dpr, 0, 0, dpr, 0, 0);
        this._paintRange(lc, range);
        g.drawImage(layer, 0, 0, w, h);
      }

      this._paperGrain(g);
      return plate;
    }

    _ridgePoints(range) {
      const w = this.width;
      const pts = [];
      const step = Math.max(2.5, w / 520);
      for (let x = -w * 0.12; x <= w * 1.12; x += step) {
        pts.push({ x, y: this._ridgeY(x, range) });
      }
      return pts;
    }

    _traceLine(g, pts, offsetY = 0) {
      for (let i = 0; i < pts.length; i++) {
        const x = pts[i].x;
        const y = pts[i].y + offsetY;
        if (i === 0) g.moveTo(x, y);
        else g.lineTo(x, y);
      }
    }

    _traceBody(g, pts, offsetY = 0) {
      const h = this.height;
      g.moveTo(pts[0].x, pts[0].y + offsetY);
      for (let i = 1; i < pts.length; i++) g.lineTo(pts[i].x, pts[i].y + offsetY);
      g.lineTo(pts[pts.length - 1].x, h + 40);
      g.lineTo(pts[0].x, h + 40);
      g.closePath();
    }

    _paintRange(g, range) {
      const w = this.width;
      const h = this.height;
      const pts = this._ridgePoints(range);
      const A = range.alpha * (this.tone || 1);
      const base = range.base * h;

      g.save();
      g.globalAlpha = 1;
      g.globalCompositeOperation = 'source-over';

      // 2. The body: a wash that is dense at the ridge and dries towards the
      // foot of the range.
      g.save();
      g.beginPath();
      this._traceBody(g, pts);
      g.clip();
      const wash = g.createLinearGradient(0, base - 0.2 * h, 0, base + 0.08 * h);
      wash.addColorStop(0, ink(A));
      wash.addColorStop(0.5, ink(A * 0.9));
      wash.addColorStop(1, ink(A * 0.66));
      g.fillStyle = wash;
      g.fillRect(0, 0, w, h);


      // 3. Mist eats the foot of the range: it dissolves into the paper.
      g.save();
      g.globalCompositeOperation = 'destination-out';
      const mist = g.createLinearGradient(0, base - 0.02 * h, 0, base + 0.1 * h);
      mist.addColorStop(0, 'rgba(0,0,0,0)');
      mist.addColorStop(0.5, 'rgba(0,0,0,0.35)');
      mist.addColorStop(1, 'rgba(0,0,0,1)');
      g.fillStyle = mist;
      g.fillRect(0, 0, w, h);
      g.restore();

      g.restore();
    }
    _paperGrain(g) {
      const w = this.width;
      const h = this.height;
      const random = seededRandom(8123);
      // Fibre speckles, very faint: breaks the vector-flat look of the wash.
      for (let i = 0; i < Math.round((w * h) / 5200); i++) {
        const x = random() * w;
        const y = random() * h;
        g.fillStyle = ink(0.012 + random() * 0.022);
        g.fillRect(x, y, 0.7 + random() * 1.6, 0.5 + random() * 0.9);
      }
    }

    // ---- drawing -----------------------------------------------------------

    _drawPlate(ctx, washAlpha) {
      const w = this.width;
      const h = this.height;
      if (washAlpha > 0) {
        ctx.fillStyle = paper(washAlpha);
        ctx.fillRect(0, 0, w, h);
      }
      // Wet sheet: while the wash is still spreading the sheet is darker and
      // slightly cool, then it dries towards paper.
      if (this.veil > 0) {
        ctx.fillStyle = ink(this.veil);
        ctx.fillRect(0, 0, w, h);
      }
      if (this.plate) {
        ctx.save();
        ctx.globalAlpha = this.inkAlpha;
        ctx.drawImage(this.plate, 0, 0, w, h);
        ctx.restore();
      }
    }

    _frontier(ctx, cx, cy, radius, t) {
      const N = 200;
      ctx.beginPath();
      for (let i = 0; i <= N; i++) {
        const a = (i / N) * TAU;
        const nx = Math.cos(a) * 1.8 + 4.2;
        const ny = Math.sin(a) * 1.8 + 9.7;
        const wob =
          0.82 +
          0.34 * fbm2(nx, ny, 3) +
          0.055 * Math.sin(a * 7 + t * 2.4) +
          0.03 * Math.sin(a * 13 - t * 3.1);
        const r = radius * wob;
        const x = cx + Math.cos(a) * r;
        const y = cy + Math.sin(a) * r;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
    }

    _drawRim(ctx, cx, cy, radius, t, strength) {
      if (radius < 6 || strength <= 0.001) return;
      this._frontier(ctx, cx, cy, radius, t);
      ctx.save();
      ctx.lineCap = 'round';
      ctx.strokeStyle = ink(0.2 * strength);
      ctx.lineWidth = 1.6;
      ctx.shadowColor = ink(0.34 * strength);
      ctx.shadowBlur = 9;
      ctx.stroke();

      // Fibres of paper running ahead of the main front.
      const random = seededRandom(4242);
      ctx.strokeStyle = paper(0.5 * strength);
      ctx.lineWidth = 1;
      ctx.shadowBlur = 3;
      ctx.shadowColor = paper(0.3 * strength);
      for (let i = 0; i < 14; i++) {
        const a = random() * TAU;
        const r0 = radius * (0.97 + random() * 0.06);
        const len = radius * (0.02 + random() * 0.05);
        const x0 = cx + Math.cos(a) * r0;
        const y0 = cy + Math.sin(a) * r0;
        const bend = (random() - 0.5) * 0.7;
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.quadraticCurveTo(
          x0 + Math.cos(a + bend) * len * 0.5,
          y0 + Math.sin(a + bend) * len * 0.5,
          x0 + Math.cos(a + bend * 0.5) * len,
          y0 + Math.sin(a + bend * 0.5) * len,
        );
        ctx.stroke();
      }
      ctx.restore();
    }

    // ---- lifecycle ---------------------------------------------------------

    showFinal() {
      this.running = false;
      this.phase = 'final';
      this.showingFinal = true;
      this.wash = 0;
      this.inkAlpha = 1;
      cancelAnimationFrame(this.raf);
      this.raf = 0;
      this.canvas.style.display = 'block';
      this.canvas.style.opacity = '1';
      this.ctx.clearRect(0, 0, this.width, this.height);
      this._drawPlate(this.ctx, 0);
    }

    start(origin) {
      if (this.running) return;
      this.showingFinal = false;
      if (origin && Number.isFinite(origin.x)) {
        this.origin = { x: origin.x, y: origin.y };
      } else {
        this.origin = { x: this.width / 2, y: this.height * 0.42 };
      }
      this.mode = 'enter';
      this.wash = 1;
      this.inkAlpha = 1;
      this.veil = 0;

      if (this.reducedMotion) {
        this._commitTheme();
        this.showFinal();
        return;
      }

      this.running = true;
      this.phase = 'spreading';
      this.startTime = performance.now();
      this.canvas.style.display = 'block';
      this.canvas.style.opacity = '1';
      cancelAnimationFrame(this.raf);
      this.raf = requestAnimationFrame(this._boundFrame);
    }

    fade(origin) {
      if (this.running) return;
      this.showingFinal = false;
      if (origin && Number.isFinite(origin.x)) {
        this.origin = { x: origin.x, y: origin.y };
      }
      this.mode = 'exit';
      this.wash = 1;
      this.inkAlpha = 1;
      this.veil = 0;

      if (this.reducedMotion) {
        this._commitExit();
        this.reset();
        return;
      }
      this.running = true;
      this.phase = 'dissolving';
      this.startTime = performance.now();
      this.canvas.style.display = 'block';
      this.canvas.style.opacity = '1';
      cancelAnimationFrame(this.raf);
      this.raf = requestAnimationFrame(this._boundFrame);
    }

    reset() {
      this.running = false;
      this.showingFinal = false;
      this.phase = 'idle';
      cancelAnimationFrame(this.raf);
      this.raf = 0;
      this.ctx.clearRect(0, 0, this.width, this.height);
      this.canvas.style.display = 'none';
      this.canvas.style.opacity = '1';
    }

    stop() {
      this.reset();
    }

    destroy() {
      this.reset();
      global.removeEventListener('resize', this._resizeHandler);
      if (this.ownsCanvas && this.canvas.parentNode) {
        this.canvas.parentNode.removeChild(this.canvas);
      }
    }

    _maxRadius() {
      const { x, y } = this.origin;
      const w = this.width;
      const h = this.height;
      const dx = Math.max(x, w - x);
      const dy = Math.max(y, h - y);
      return Math.hypot(dx, dy) * 1.08;
    }

    _frame(now) {
      if (!this.running) return;
      const w = this.width;
      const h = this.height;
      const ctx = this.ctx;
      const enterDuration = 1420;
      const exitDuration = 620;
      const elapsed = now - this.startTime;

      ctx.clearRect(0, 0, w, h);

      if (this.mode === 'enter') {
        const t = clamp(elapsed / enterDuration);
        // The wash travels across the viewport at a readable pace: slightly
        // decelerating, never the near-instant jump an ease-out gives.
        const spread = clamp(t / 0.7);
        const radius = this._maxRadius() * Math.pow(spread, 0.82);
        const tSec = elapsed / 1000;

        ctx.save();
        this._frontier(ctx, this.origin.x, this.origin.y, radius, tSec);
        ctx.clip();
        this._drawPlate(ctx, 1);
        ctx.restore();

        const rim = (1 - smoothstep(0.62, 1, spread)) * 1.1 + 0.12;
        this._drawRim(ctx, this.origin.x, this.origin.y, radius, tSec, rim);

        // Page swaps underneath the opaque wash once the paper has covered it.
        if (t >= 0.42 && this.phase === 'spreading') {
          this.phase = 'drying';
          this._commitTheme();
        }

        // The sheet dries: the wet veil lifts, the painting surfaces, and the
        // canvas itself becomes transparent so the page emerges through it.
        this.veil = 0.34 * (1 - smoothstep(0.62, 0.9, t));
        this.inkAlpha = smoothstep(0.66, 0.99, t);
        if (t >= 0.7) {
          this.wash = 1 - smoothstep(0.7, 0.97, t);
        }

        if (elapsed >= enterDuration) {
          this._finishEnter();
          return;
        }
      } else {
        const t = clamp(elapsed / exitDuration);
        const ease = easeInOutSine(t);
        // Ink lifts off the paper: the wash stays opaque long enough to hide
        // the text swap, then both the wash and the pigment dissolve.
        this.wash = 1 - smoothstep(0.18, 1, ease);
        this.inkAlpha = 1 - smoothstep(0.28, 1, ease);
        if (t >= 0.22 && this.phase === 'dissolving') {
          this.phase = 'clearing';
          this._commitExit();
        }
        this._drawPlate(ctx, this.wash);
        if (elapsed >= exitDuration) {
          this._finishExit();
          return;
        }
      }

      this.raf = requestAnimationFrame(this._boundFrame);
    }

    _finishEnter() {
      this.running = false;
      this.phase = 'final';
      this.showingFinal = true;
      this.wash = 0;
      this.inkAlpha = 1;
      cancelAnimationFrame(this.raf);
      this.raf = 0;
      this.ctx.clearRect(0, 0, this.width, this.height);
      this._drawPlate(this.ctx, 0);
      if (typeof this.options.onSettled === 'function') this.options.onSettled();
      this.canvas.dispatchEvent(new CustomEvent('inkwash:complete'));
    }

    _finishExit() {
      this.running = false;
      this.phase = 'idle';
      cancelAnimationFrame(this.raf);
      this.raf = 0;
      this.reset();
    }

    _commitTheme() {
      // Fires while the opaque wash still covers the page, so the palette
      // swap is never visible. onComplete is kept for API compatibility and
      // now means "the ink theme is live"; onSettled fires at the visual end.
      if (typeof this.options.onThemeCommit === 'function') this.options.onThemeCommit();
      if (typeof this.options.onComplete === 'function') this.options.onComplete();
      this.canvas.dispatchEvent(new CustomEvent('inkwash:commit'));
    }

    _commitExit() {
      if (typeof this.options.onExit === 'function') this.options.onExit();
      this.canvas.dispatchEvent(new CustomEvent('inkwash:exit'));
    }
  }

  global.InkWashTransition = InkWashTransition;
})(window);
