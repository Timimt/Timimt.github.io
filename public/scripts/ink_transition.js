/*
 * InkWashTransition — procedural Chinese ink-wash transition
 * Dependency-free Canvas 2D implementation.
 *
 * Integration:
 *   const ink = new InkWashTransition({
 *     onComplete: () => document.documentElement.dataset.theme = 'ink'
 *   });
 *   document.querySelector('#theme-toggle').addEventListener('click', () => ink.start());
 *
 * The canvas draws only the transition artwork. Your existing website CSS is
 * responsible for switching the page's actual colors/layout at onComplete.
 */
(function (global) {
  'use strict';

  const clamp = (v, min = 0, max = 1) => Math.max(min, Math.min(max, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const smoothstep = (a, b, x) => {
    const t = clamp((x - a) / (b - a));
    return t * t * (3 - 2 * t);
  };
  const easeOutCubic = t => 1 - Math.pow(1 - clamp(t), 3);
  const easeInQuad = t => clamp(t) * clamp(t);
  const easeOutBack = t => {
    const c1 = 1.70158, c3 = c1 + 1;
    const x = clamp(t) - 1;
    return 1 + c3 * x * x * x + c1 * x * x;
  };

  function hash32(n) {
    n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
    n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
    return (n ^ (n >>> 16)) >>> 0;
  }

  function seededRandom(seed) {
    let state = seed >>> 0;
    return function () {
      state = (state + 0x6D2B79F5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // Smooth, deterministic 1-D value noise. The angular input is periodicized
  // by mixing several sine harmonics in the ink-boundary function below.
  function valueNoise1D(x, seed) {
    const i = Math.floor(x), f = x - i;
    const a = hash32(i + seed) / 4294967295;
    const b = hash32(i + 1 + seed) / 4294967295;
    const u = f * f * (3 - 2 * f);
    return lerp(a, b, u) * 2 - 1;
  }

  function cubicPoint(p0, p1, p2, p3, t) {
    const mt = 1 - t;
    return {
      x: mt * mt * mt * p0.x + 3 * mt * mt * t * p1.x + 3 * mt * t * t * p2.x + t * t * t * p3.x,
      y: mt * mt * mt * p0.y + 3 * mt * mt * t * p1.y + 3 * mt * t * t * p2.y + t * t * t * p3.y
    };
  }

  function cubicTangent(p0, p1, p2, p3, t) {
    const mt = 1 - t;
    return {
      x: 3 * mt * mt * (p1.x - p0.x) + 6 * mt * t * (p2.x - p1.x) + 3 * t * t * (p3.x - p2.x),
      y: 3 * mt * mt * (p1.y - p0.y) + 6 * mt * t * (p2.y - p1.y) + 3 * t * t * (p3.y - p2.y)
    };
  }

  class InkWashTransition {
    constructor(options = {}) {
      this.options = options;
      this.duration = options.duration || 7600;
      this.quality = clamp(options.quality == null ? 0.34 : options.quality, 0.2, 0.65);
      this.canvas = options.canvas || document.createElement('canvas');
      this.ownsCanvas = !options.canvas;
      this.canvas.classList.add('ink-wash-transition-canvas');
      Object.assign(this.canvas.style, {
        position: 'fixed', inset: '0', width: '100vw', height: '100vh',
        display: 'block', pointerEvents: 'none', zIndex: String(options.zIndex == null ? 0 : options.zIndex),
        opacity: '1'
      });
      if (this.ownsCanvas) document.body.appendChild(this.canvas);
      this.ctx = this.canvas.getContext('2d', { alpha: true, desynchronized: true });
      this.running = false;
      this.showingFinal = false;
      this.raf = 0;
      this.startTime = 0;
      this.lastTime = 0;
      this.width = 1;
      this.height = 1;
      this.dpr = 1;
      this.inkCanvas = document.createElement('canvas');
      this.inkCtx = this.inkCanvas.getContext('2d', { alpha: true });
      this.diffusionImage = null;
      this.diffusionData = null;
      this.diffusionW = 0;
      this.diffusionH = 0;
      this.splashes = [];
      this.reducedMotion = !!(global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches);
      this._resizeHandler = () => this.resize();
      global.addEventListener('resize', this._resizeHandler, { passive: true });
      this.resize();
      this._boundFrame = t => this._frame(t);
    }

    resize() {
      const rect = global.visualViewport
        ? { width: global.visualViewport.width, height: global.visualViewport.height }
        : { width: global.innerWidth, height: global.innerHeight };
      this.width = Math.max(1, rect.width);
      this.height = Math.max(1, rect.height);
      this.dpr = Math.min(global.devicePixelRatio || 1, 2);
      this.canvas.width = Math.round(this.width * this.dpr);
      this.canvas.height = Math.round(this.height * this.dpr);
      this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

      // Diffusion is evaluated at a reduced resolution, then smoothly upscaled.
      // This keeps the per-frame pixel workload bounded on mobile devices.
      this.diffusionW = Math.min(520, Math.max(160, Math.round(this.width * this.quality)));
      this.diffusionH = Math.min(320, Math.max(100, Math.round(this.height * this.quality)));
      this.inkCanvas.width = this.diffusionW;
      this.inkCanvas.height = this.diffusionH;
      this.diffusionImage = this.inkCtx.createImageData(this.diffusionW, this.diffusionH);
      this.diffusionData = this.diffusionImage.data;
      this._buildSplashParticles();
      if (this.showingFinal) this._drawFinalStill();
    }

    _buildSplashParticles() {
      const random = seededRandom(902104);
      this.splashes = [
        { time: 1000, x: 0.32, y: 0.37, items: [] },
        { time: 1450, x: 0.66, y: 0.42, items: [] }
      ];
      for (let s = 0; s < this.splashes.length; s++) {
        const count = this.reducedMotion ? 6 : 11;
        for (let i = 0; i < count; i++) {
          const angle = -Math.PI * 0.92 + random() * Math.PI * 1.84;
          const speed = (0.13 + random() * 0.42) * this.width; // px/s
          this.splashes[s].items.push({
            vx: Math.cos(angle) * speed,
            vy: Math.sin(angle) * speed - (0.05 + random() * 0.13) * this.height,
            radius: (0.7 + random() * 2.3) * Math.max(0.7, this.width / 1200),
            life: 0.35 + random() * 0.55,
            seed: random() * 20
          });
        }
      }
    }

    start() {
      if (this.running) return;
      if (this.reducedMotion) {
        this._drawReducedFinal();
        this._finish();
        return;
      }
      this.running = true;
      this.showingFinal = false;
      this.startTime = performance.now();
      this.lastTime = this.startTime;
      this.canvas.style.display = 'block';
      this.canvas.style.opacity = '1';
      cancelAnimationFrame(this.raf);
      this.raf = requestAnimationFrame(this._boundFrame);
    }

    showFinal() {
      this.running = false;
      this.showingFinal = true;
      cancelAnimationFrame(this.raf);
      this.raf = 0;
      this.canvas.style.display = 'block';
      this.canvas.style.opacity = '1';
      this._drawFinalStill();
    }

    stop() {
      this.running = false;
      cancelAnimationFrame(this.raf);
      this.raf = 0;
      this.ctx.clearRect(0, 0, this.width, this.height);
    }

    destroy() {
      this.stop();
      global.removeEventListener('resize', this._resizeHandler);
      if (this.ownsCanvas && this.canvas.parentNode) this.canvas.parentNode.removeChild(this.canvas);
    }

    _frame(now) {
      if (!this.running) return;
      const elapsed = now - this.startTime;
      this._currentTime = elapsed / 1000;
      const dt = Math.min(0.05, Math.max(0, (now - this.lastTime) / 1000));
      this.lastTime = now;
      this.ctx.clearRect(0, 0, this.width, this.height);
      this._drawInkDiffusion(elapsed / 1000);
      this._drawDrops(elapsed);
      this._drawSplashes(elapsed / 1000);
      this._drawLandscape(elapsed / 1000, dt);
      this._drawBirds(elapsed / 1000);

      if (elapsed >= this.duration) {
        this._finish();
        return;
      }
      this.raf = requestAnimationFrame(this._boundFrame);
    }

    _finish() {
      this.running = false;
      this.showingFinal = true;
      cancelAnimationFrame(this.raf);
      this.raf = 0;
      // Freeze the final artwork as a still background instead of removing it.
      this._drawFinalStill();
      // The site changes its actual CSS theme through this callback.
      if (typeof this.options.onComplete === 'function') this.options.onComplete();
      this.canvas.dispatchEvent(new CustomEvent('inkwash:complete'));
    }

    _drawFinalStill() {
      this._currentTime = this.duration / 1000;
      this.ctx.clearRect(0, 0, this.width, this.height);
      // Keep a stable ink bloom and landscape after the motion has ended.
      this._drawInkDiffusion(3.8, 0.32);
      this._drawLandscape(7.6, 0);
    }

    _drawReducedFinal() {
      this._drawFinalStill();
    }

    reset() {
      // Call this when returning to the original beige theme.
      this.running = false;
      cancelAnimationFrame(this.raf);
      this.raf = 0;
      this.ctx.clearRect(0, 0, this.width, this.height);
      this.canvas.style.display = 'none';
      this.canvas.style.opacity = '1';
      this.showingFinal = false;
    }

    _drawDrops(elapsedMs) {
      const drops = [
        { start: 250, end: 1000, x: 0.32, y: 0.37, w: 15, h: 31, phase: 0.1 },
        { start: 800, end: 1450, x: 0.66, y: 0.42, w: 12, h: 26, phase: 1.7 }
      ];
      const ctx = this.ctx;
      for (const d of drops) {
        if (elapsedMs < d.start || elapsedMs > d.end + 180) continue;
        const duration = d.end - d.start;
        const u = clamp((elapsedMs - d.start) / duration);
        const impactAge = (elapsedMs - d.end) / 1000;
        let x = d.x * this.width;
        let y;
        let sx = 1, sy = 1, alpha = 1;
        if (u < 1) {
          // y(t) = y0 + (y1-y0) * (0.18u + 0.82u²): accelerating fall.
          const fall = 0.18 * u + 0.82 * u * u;
          y = -0.075 * this.height + (d.y * this.height + 0.075 * this.height) * fall;
          sx = 0.92 + 0.12 * u;
          sy = 1.08 - 0.12 * u;
        } else {
          // Short impact squash, rebound, then fade into the spreading stain.
          const k = clamp(impactAge / 0.18);
          sx = 1 + 0.38 * Math.exp(-k * 9) * Math.sin(k * 8);
          sy = 1 - 0.48 * Math.exp(-k * 9) * Math.sin(k * 8);
          y = d.y * this.height + (impactAge > 0 ? Math.min(3, impactAge * 14) : 0);
          alpha = 1 - smoothstep(0.04, 0.18, impactAge);
        }
        if (alpha <= 0) continue;
        ctx.save();
        ctx.translate(x, y);
        ctx.scale(sx, sy);
        ctx.globalAlpha = alpha;
        ctx.fillStyle = '#171914';
        ctx.beginPath();
        ctx.moveTo(0, -d.h * 0.58);
        ctx.bezierCurveTo(d.w * 0.08, -d.h * 0.23, d.w * 0.62, d.h * 0.08, d.w * 0.47, d.h * 0.38);
        ctx.bezierCurveTo(d.w * 0.31, d.h * 0.72, -d.w * 0.31, d.h * 0.72, -d.w * 0.47, d.h * 0.38);
        ctx.bezierCurveTo(-d.w * 0.62, d.h * 0.08, -d.w * 0.08, -d.h * 0.23, 0, -d.h * 0.58);
        ctx.closePath();
        ctx.fill();
        // A very small, soft outer halo gives the drop a wet edge.
        ctx.shadowColor = 'rgba(20,22,18,0.24)';
        ctx.shadowBlur = 5;
        ctx.strokeStyle = 'rgba(24,25,21,0.22)';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.restore();
      }
    }

    _drawSplashes(timeSec) {
      const ctx = this.ctx;
      const gravity = 0.92 * this.height;
      for (const splash of this.splashes) {
        const age = timeSec - splash.time / 1000;
        if (age < 0 || age > 0.95) continue;
        for (const p of splash.items) {
          const t = age;
          const x = splash.x * this.width + p.vx * t;
          const y = splash.y * this.height + p.vy * t + 0.5 * gravity * t * t;
          const alpha = (1 - smoothstep(0, p.life, t)) * 0.78;
          if (alpha <= 0 || x < -10 || x > this.width + 10 || y < -10 || y > this.height + 10) continue;
          ctx.save();
          ctx.globalAlpha = alpha;
          ctx.fillStyle = '#22241F';
          ctx.beginPath();
          ctx.ellipse(x, y, p.radius * 0.72, p.radius * (1.0 + p.seed * 0.025), p.seed, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
      }
    }

    _drawInkDiffusion(timeSec, opacity = 1) {
      const sources = [
        { x: 0.32, y: 0.37, impact: 1.000, mass: 0.120, seed: 13 },
        { x: 0.66, y: 0.42, impact: 1.450, mass: 0.110, seed: 37 }
      ];
      const w = this.diffusionW, h = this.diffusionH;
      const data = this.diffusionData;
      const scaleX = this.width / w, scaleY = this.height / h;
      const D = 0.006; // normalized diffusion coefficient; x,y are measured in W units.
      const k = 1.55;  // concentration-to-opacity conversion factor.
      const t = timeSec;
      const dissolve = 1 - smoothstep(2.0, 3.8, t) * 0.94;

      for (let py = 0; py < h; py++) {
        const y = (py + 0.5) * scaleY;
        const ny = y / this.width;
        for (let px = 0; px < w; px++) {
          const x = (px + 0.5) * scaleX;
          let concentration = 0;
          for (const s of sources) {
            const age = t - s.impact;
            if (age <= 0) continue;
            // 2-D heat-kernel solution: C = M/(4πDt) * exp(-r²/(4Dt)).
            // t is clamped away from zero to avoid a singular point source.
            const te = Math.max(0.035, age);
            const denom = 4 * D * te;
            const dx = (x - s.x * this.width) / this.width;
            const dy = (y - s.y * this.height) / this.width;
            const theta = Math.atan2(dy, dx);
            const boundaryWarp = 1
              + 0.075 * Math.sin(3 * theta + s.seed)
              + 0.038 * Math.sin(7 * theta - s.seed * 0.3)
              + 0.028 * Math.sin(11 * theta + te * 0.55 + s.seed * 0.7);
            const r2 = (dx * dx + dy * dy) / (boundaryWarp * boundaryWarp);
            concentration += (s.mass / (Math.PI * denom)) * Math.exp(-r2 / denom);
          }
          // Beer-Lambert-like conversion prevents two stains from simply
          // adding alpha linearly: alpha = 1 - exp(-k * total concentration).
          let alpha = 1 - Math.exp(-k * concentration);
          // Paper-fiber texture: deterministic, subtle variation only near edges.
          const grain = Math.sin(px * 12.9898 + py * 78.233) * Math.sin(px * 0.31 + py * 0.17);
          alpha *= clamp(0.985 + grain * 0.012, 0.96, 1);
          const i = (py * w + px) * 4;
          data[i] = 34;
          data[i + 1] = 36;
          data[i + 2] = 31;
          data[i + 3] = Math.round(clamp(alpha * opacity * dissolve, 0, 0.92) * 255);
        }
      }
      this.inkCtx.putImageData(this.diffusionImage, 0, 0);
      this.ctx.save();
      this.ctx.imageSmoothingEnabled = true;
      this.ctx.globalAlpha = 0.94 * opacity;
      this.ctx.drawImage(this.inkCanvas, 0, 0, this.width, this.height);
      this.ctx.restore();

      // Add a few fine capillary branches near the expanding outer edge.
      this._drawInkFibers(timeSec, sources);
    }

    _drawInkFibers(timeSec, sources) {
      const ctx = this.ctx;
      for (const s of sources) {
        const age = timeSec - s.impact;
        if (age < 0.32 || age > 3.5) continue;
        const progress = smoothstep(0.32, 2.5, age);
        const baseR = this.width * Math.sqrt(4 * 0.006 * Math.max(0.035, age)) * 1.8;
        const random = seededRandom(s.seed * 71);
        ctx.save();
        ctx.globalAlpha = 0.12 * (1 - smoothstep(2.6, 3.5, age));
        ctx.strokeStyle = '#292B26';
        for (let i = 0; i < 17; i++) {
          const a = (i / 17) * Math.PI * 2 + (random() - 0.5) * 0.18;
          const len = baseR * (0.035 + random() * 0.12) * progress;
          const r = baseR * (0.88 + random() * 0.19);
          const x = s.x * this.width + Math.cos(a) * r;
          const y = s.y * this.height + Math.sin(a) * r;
          ctx.lineWidth = 0.45 + random() * 0.8;
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.quadraticCurveTo(
            x + Math.cos(a + 0.3) * len * 0.45,
            y + Math.sin(a + 0.3) * len * 0.45,
            x + Math.cos(a + 0.12) * len,
            y + Math.sin(a + 0.12) * len
          );
          ctx.stroke();
        }
        ctx.restore();
      }
    }

    _drawLandscape(timeSec) {
      const ctx = this.ctx;
      const reveal = p => smoothstep(p[0], p[1], timeSec);
      const far = reveal([2.1, 3.35]);
      const deep = reveal([2.65, 3.85]);
      const high = reveal([3.15, 4.55]);
      const fore = reveal([3.7, 5.0]);
      const fog = reveal([3.0, 4.35]);
      const water = reveal([4.15, 5.25]);
      const compact = this.width < 700;

      ctx.save();
      if (compact) {
        ctx.beginPath();
        ctx.rect(0, this.height * 0.2, this.width, this.height * 0.8);
        ctx.clip();
      }

      if (far > 0) {
        this._drawMountain(
          ctx,
          [
            [-0.08, 0.59], [0.02, 0.49], [0.09, 0.55], [0.17, 0.43],
            [0.27, 0.52], [0.36, 0.46], [0.46, 0.57]
          ],
          0.67,
          {
            top: 'rgba(83,86,79,0.23)',
            middle: 'rgba(95,98,90,0.13)',
            contour: 'rgba(65,69,63,0.36)',
            texture: 'rgba(69,73,67,0.18)'
          },
          0.78 * far,
          0.9,
          211,
          28
        );
        this._drawMountain(
          ctx,
          [
            [0.46, 0.56], [0.54, 0.47], [0.61, 0.52], [0.68, 0.39],
            [0.76, 0.5], [0.86, 0.42], [0.95, 0.51], [1.08, 0.45]
          ],
          0.66,
          {
            top: 'rgba(91,94,86,0.19)',
            middle: 'rgba(108,111,102,0.1)',
            contour: 'rgba(70,74,67,0.32)',
            texture: 'rgba(74,78,71,0.15)'
          },
          0.7 * far,
          0.8,
          227,
          24
        );
      }

      if (deep > 0) {
        this._drawMountain(
          ctx,
          [
            [-0.05, 0.74], [0.06, 0.62], [0.14, 0.67], [0.24, 0.55],
            [0.33, 0.64], [0.43, 0.58], [0.52, 0.73]
          ],
          0.83,
          {
            top: 'rgba(68,72,65,0.4)',
            middle: 'rgba(83,87,79,0.2)',
            contour: 'rgba(52,56,50,0.5)',
            texture: 'rgba(55,59,53,0.25)'
          },
          0.72 * deep,
          1,
          307,
          40
        );
        this._drawMountain(
          ctx,
          [
            [0.43, 0.7], [0.52, 0.57], [0.59, 0.63], [0.66, 0.48],
            [0.73, 0.59], [0.82, 0.52], [0.9, 0.64], [1.05, 0.59]
          ],
          0.8,
          {
            top: 'rgba(61,65,58,0.34)',
            middle: 'rgba(81,85,77,0.18)',
            contour: 'rgba(48,52,46,0.45)',
            texture: 'rgba(52,56,50,0.22)'
          },
          0.64 * deep,
          0.9,
          331,
          34
        );
      }

      if (fog > 0) this._drawFog(ctx, timeSec, fog * 0.62, 0.52);

      if (high > 0) {
        // Asymmetric "high distance" main peak: strong at the right, open paper at the left.
        this._drawMountain(
          ctx,
          [
            [0.48, 0.8], [0.53, 0.72], [0.57, 0.65], [0.61, 0.69],
            [0.64, 0.57], [0.68, 0.61], [0.72, 0.49], [0.76, 0.4],
            [0.785, 0.33], [0.805, 0.39], [0.825, 0.31], [0.845, 0.38],
            [0.87, 0.35], [0.895, 0.47], [0.92, 0.52], [0.955, 0.59],
            [0.99, 0.62], [1.06, 0.69]
          ],
          0.86,
          {
            top: 'rgba(40,44,38,0.72)',
            middle: 'rgba(58,62,55,0.4)',
            contour: 'rgba(31,35,30,0.78)',
            texture: 'rgba(31,35,30,0.38)'
          },
          0.96 * high,
          1.8,
          409,
          112
        );
        this._drawMountain(
          ctx,
          [
            [0.07, 0.85], [0.12, 0.76], [0.16, 0.79], [0.2, 0.68],
            [0.235, 0.73], [0.265, 0.62], [0.3, 0.69], [0.33, 0.72],
            [0.37, 0.66], [0.405, 0.72], [0.44, 0.77], [0.49, 0.86]
          ],
          0.94,
          {
            top: 'rgba(58,62,55,0.42)',
            middle: 'rgba(75,79,71,0.2)',
            contour: 'rgba(43,47,41,0.55)',
            texture: 'rgba(45,49,43,0.24)'
          },
          0.7 * high,
          1.15,
          433,
          42
        );
      }

      if (fore > 0) {
        this._drawMountain(
          ctx,
          [
            [-0.08, 0.92], [0.01, 0.75], [0.08, 0.81], [0.15, 0.71],
            [0.21, 0.79], [0.28, 0.73], [0.35, 0.89]
          ],
          1.08,
          {
            top: 'rgba(35,39,34,0.8)',
            middle: 'rgba(41,45,39,0.46)',
            contour: 'rgba(26,30,26,0.88)',
            texture: 'rgba(27,31,27,0.46)'
          },
          0.98 * fore,
          1.7,
          503,
          70
        );
        this._drawMountain(
          ctx,
          [
            [0.76, 1.02], [0.82, 0.84], [0.88, 0.9], [0.94, 0.73],
            [1.03, 0.81]
          ],
          1.08,
          {
            top: 'rgba(36,40,35,0.68)',
            middle: 'rgba(46,50,44,0.34)',
            contour: 'rgba(28,32,28,0.78)',
            texture: 'rgba(28,32,28,0.38)'
          },
          0.88 * fore,
          1.35,
          521,
          46
        );
        this._drawRockBrush(ctx, fore);
      }

      if (fog > 0) this._drawFog(ctx, timeSec, fog * 0.78, 0.72);
      if (water > 0) this._drawWater(ctx, timeSec, water);
      ctx.restore();
    }

    _drawMountain(ctx, points, baseline, palette, alpha, weight, seed, textureCount) {
      const w = this.width, h = this.height;
      if (alpha <= 0) return;
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.beginPath();
      ctx.moveTo(points[0][0] * w, baseline * h);
      ctx.lineTo(points[0][0] * w, points[0][1] * h);
      for (let i = 1; i < points.length; i++) {
        const prev = points[i - 1], cur = points[i];
        const mx = (prev[0] + cur[0]) * 0.5 * w;
        const my = (prev[1] + cur[1]) * 0.5 * h;
        ctx.quadraticCurveTo(prev[0] * w, prev[1] * h, mx, my);
      }
      const last = points[points.length - 1];
      ctx.quadraticCurveTo(last[0] * w, last[1] * h, last[0] * w, baseline * h);
      ctx.closePath();

      // A diffused under-wash breaks up the vector edge before the crisp ridge.
      ctx.save();
      ctx.filter = `blur(${Math.max(3, Math.min(14, w * 0.007))}px)`;
      ctx.globalAlpha = alpha * 0.3;
      ctx.fillStyle = palette.top;
      ctx.fill();
      ctx.restore();

      const peakY = Math.min(...points.map(point => point[1])) * h;
      const fill = ctx.createLinearGradient(0, peakY, 0, baseline * h);
      fill.addColorStop(0, palette.top);
      fill.addColorStop(0.62, palette.middle);
      fill.addColorStop(1, 'rgba(31,35,30,0)');
      ctx.fillStyle = fill;
      ctx.fill();

      ctx.globalAlpha = alpha * 0.78;
      ctx.strokeStyle = palette.contour;
      ctx.lineWidth = Math.max(0.65, w * 0.0008 * weight);
      ctx.beginPath();
      ctx.moveTo(points[0][0] * w, points[0][1] * h);
      for (let i = 1; i < points.length; i++) {
        const prev = points[i - 1], cur = points[i];
        const mx = (prev[0] + cur[0]) * 0.5 * w;
        const my = (prev[1] + cur[1]) * 0.5 * h;
        ctx.quadraticCurveTo(prev[0] * w, prev[1] * h, mx, my);
      }
      ctx.stroke();

      // Dry-brush texture strokes stay clipped inside the rock mass.
      ctx.globalAlpha = alpha;
      ctx.clip();
      const random = seededRandom(seed);
      const minX = Math.min(...points.map(point => point[0])) * w;
      const maxX = Math.max(...points.map(point => point[0])) * w;
      ctx.strokeStyle = palette.texture;
      ctx.lineCap = 'round';
      for (let i = 0; i < textureCount; i++) {
        const x = minX + random() * Math.max(1, maxX - minX);
        const y = peakY + random() * Math.max(1, baseline * h - peakY);
        const length = (5 + random() * 25) * Math.max(0.75, w / 1200);
        const drop = length * (0.25 + random() * 0.7);
        ctx.lineWidth = (0.45 + random() * 1.1) * Math.max(0.8, w / 1200);
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.quadraticCurveTo(
          x + length * (0.35 + random() * 0.3),
          y + drop * 0.25,
          x + length * (random() < 0.5 ? 1 : 0.55),
          y + drop
        );
        ctx.stroke();
      }
      ctx.globalAlpha = alpha * 0.3;
      ctx.fillStyle = palette.contour;
      for (let i = 0; i < Math.floor(textureCount * 0.45); i++) {
        const x = minX + random() * Math.max(1, maxX - minX);
        const y = peakY + random() * Math.max(1, baseline * h - peakY);
        const radius = (0.35 + random() * 1.2) * Math.max(0.8, w / 1200);
        ctx.beginPath();
        ctx.ellipse(x, y, radius * 1.6, radius, random(), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    _drawRockBrush(ctx, strength) {
      const w = this.width, h = this.height;
      ctx.save();
      ctx.globalAlpha = 0.20 * strength;
      ctx.strokeStyle = '#20231F';
      ctx.lineCap = 'round';
      const strokes = [
        [0.01, 0.79, 0.08, 0.75, 0.14, 0.8],
        [0.04, 0.85, 0.11, 0.78, 0.18, 0.84],
        [0.1, 0.9, 0.17, 0.81, 0.24, 0.87],
        [0.15, 0.94, 0.21, 0.84, 0.29, 0.91],
        [0.79, 0.9, 0.86, 0.78, 0.93, 0.84],
        [0.86, 0.94, 0.93, 0.82, 1.0, 0.87]
      ];
      for (let i = 0; i < strokes.length; i++) {
        const p = strokes[i];
        ctx.lineWidth = (1.2 + i * 0.35) * Math.max(0.8, w / 1200);
        ctx.beginPath();
        ctx.moveTo(p[0] * w, p[1] * h);
        ctx.quadraticCurveTo(p[2] * w, p[3] * h, p[4] * w, p[5] * h);
        ctx.stroke();
      }
      ctx.restore();
    }

    _drawPines(ctx, strength) {
      if (strength <= 0) return;
      const w = this.width, h = this.height;
      const trees = [
        { x: 0.075, y: 0.79, scale: 1.0, lean: -0.015 },
        { x: 0.145, y: 0.825, scale: 0.72, lean: 0.022 },
        { x: 0.89, y: 0.805, scale: 0.66, lean: 0.03 }
      ];
      ctx.save();
      ctx.globalAlpha = 0.5 * strength;
      ctx.strokeStyle = '#20241f';
      ctx.fillStyle = '#20241f';
      ctx.lineCap = 'round';
      for (const tree of trees) {
        const unit = Math.max(0.75, Math.min(1.2, w / 1200)) * tree.scale;
        const x = tree.x * w;
        const y = tree.y * h;
        ctx.lineWidth = 2.1 * unit;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.bezierCurveTo(
          x + tree.lean * w * 0.15,
          y - 36 * unit,
          x + tree.lean * w * 0.3,
          y - 74 * unit,
          x + tree.lean * w * 0.45,
          y - 112 * unit
        );
        ctx.stroke();
        for (let level = 0; level < 6; level++) {
          const branchY = y - (22 + level * 15) * unit;
          const branchX = x + tree.lean * w * (0.06 + level * 0.052);
          const direction = level % 2 === 0 ? 1 : -1;
          const reach = (22 + ((level * 7) % 11)) * unit;
          ctx.lineWidth = 1.05 * unit;
          ctx.beginPath();
          ctx.moveTo(branchX, branchY);
          ctx.bezierCurveTo(
            branchX + direction * reach * 0.28,
            branchY - 4 * unit,
            branchX + direction * reach * 0.72,
            branchY + 3 * unit,
            branchX + direction * reach,
            branchY - 2 * unit
          );
          ctx.stroke();

          // Sparse fan-shaped needles are closer to calligraphic pine foliage
          // than a symmetrical triangle.
          for (let needle = 0; needle < 4; needle++) {
            const nx = branchX + direction * reach * (0.56 + needle * 0.11);
            const ny = branchY - 1 + needle * 0.65 * unit;
            ctx.lineWidth = 0.68 * unit;
            ctx.beginPath();
            ctx.moveTo(nx, ny);
            ctx.quadraticCurveTo(
              nx + direction * 4.5 * unit,
              ny - 6 * unit,
              nx + direction * 8.5 * unit,
              ny - 3.5 * unit
            );
            ctx.stroke();
          }
          if (level % 2 === 1) {
            const counterReach = reach * 0.48;
            ctx.lineWidth = 0.85 * unit;
            ctx.beginPath();
            ctx.moveTo(branchX, branchY + 1 * unit);
            ctx.quadraticCurveTo(
              branchX - direction * counterReach * 0.55,
              branchY - 2 * unit,
              branchX - direction * counterReach,
              branchY + 1.5 * unit
            );
            ctx.stroke();
          }
        }
      }
      ctx.restore();
    }

    _drawFog(ctx, timeSec, strength, vertical = 0.6) {
      const w = this.width, h = this.height;
      const random = seededRandom(997);
      const groups = [
        { x: 0.08, y: vertical - 0.025, width: 0.38, phase: 0.2 },
        { x: 0.43, y: vertical + 0.012, width: 0.46, phase: 2.1 },
        { x: 0.78, y: vertical - 0.005, width: 0.36, phase: 4.0 }
      ];
      ctx.save();
      for (const g of groups) {
        const drift = Math.sin(timeSec * 0.36 + g.phase) * 0.025;
        const x = (g.x + drift) * w;
        const y = g.y * h;
        for (let lobe = 0; lobe < 7; lobe++) {
          const offset = (lobe - 3) * g.width * w * 0.13;
          const lobeX = x + offset + Math.sin(lobe * 1.8 + g.phase) * w * 0.016;
          const lobeY = y + Math.sin(lobe * 1.31 + g.phase) * h * 0.012;
          const radius = w * g.width * (0.085 + random() * 0.045);
          const grad = ctx.createRadialGradient(lobeX, lobeY, 0, lobeX, lobeY, radius);
          grad.addColorStop(0, 'rgba(247,244,235,0.66)');
          grad.addColorStop(0.46, 'rgba(243,240,231,0.34)');
          grad.addColorStop(1, 'rgba(243,240,231,0)');
          ctx.globalAlpha = strength * (0.32 + random() * 0.18);
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.ellipse(
            lobeX,
            lobeY,
            radius,
            radius * (0.18 + random() * 0.1),
            (random() - 0.5) * 0.05,
            0,
            Math.PI * 2
          );
          ctx.fill();
        }

        // Broken calligraphic wisps keep the cloud from becoming a plain ellipse.
        ctx.globalAlpha = strength * 0.2;
        ctx.strokeStyle = '#F7F4EB';
        ctx.lineWidth = Math.max(1.2, h * 0.0024);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(x - g.width * w * 0.46, y + h * 0.006);
        ctx.bezierCurveTo(
          x - g.width * w * 0.2,
          y - h * 0.028,
          x + g.width * w * 0.12,
          y + h * 0.029,
          x + g.width * w * 0.3,
          y - h * 0.006
        );
        ctx.bezierCurveTo(
          x + g.width * w * 0.37,
          y - h * 0.018,
          x + g.width * w * 0.43,
          y + h * 0.013,
          x + g.width * w * 0.5,
          y
        );
        ctx.stroke();
      }
      ctx.restore();
    }

    _drawWater(ctx, timeSec, strength) {
      const w = this.width, h = this.height;
      const random = seededRandom(619);
      ctx.save();
      ctx.lineCap = 'round';
      for (let row = 0; row < 13; row++) {
        const y = (0.76 + row * 0.018) * h;
        const count = row < 5 ? 6 : 8;
        for (let column = 0; column < count; column++) {
          const x = (0.04 + random() * 0.82) * w;
          const length = (18 + random() * 42) * Math.max(0.8, w / 1200);
          const wave = Math.sin(timeSec * 0.32 + row * 1.37 + column * 2.1) * 1.4;
          ctx.globalAlpha = strength * (0.1 + random() * 0.14);
          ctx.strokeStyle = row % 3 === 0 ? '#30342e' : '#696c63';
          ctx.lineWidth =
            (0.45 + (row % 4) * 0.14) * Math.max(0.8, w / 1200);
          ctx.beginPath();
          ctx.moveTo(x, y + wave);
          ctx.quadraticCurveTo(
            x + length * 0.5,
            y - 3.2 + wave,
            x + length,
            y + wave * 0.35
          );
          ctx.stroke();
        }
      }

      // Three long horizon lines anchor the wavelets without looking like contours.
      for (let line = 0; line < 3; line++) {
        const y = (0.75 + line * 0.012) * h;
        ctx.globalAlpha = strength * (0.12 + line * 0.025);
        ctx.strokeStyle = '#5d6159';
        ctx.lineWidth = Math.max(0.5, 0.7 * Math.max(0.8, w / 1200));
        ctx.beginPath();
        ctx.moveTo(w * (0.04 + line * 0.07), y);
        ctx.bezierCurveTo(
          w * 0.3,
          y - h * 0.006,
          w * 0.67,
          y + h * 0.006,
          w * 0.96,
          y - h * 0.002
        );
        ctx.stroke();
      }

      // A few short vertical strokes suggest reflections beneath the main peak.
      ctx.globalAlpha = strength * 0.12;
      ctx.strokeStyle = '#4b5048';
      for (let i = 0; i < 15; i++) {
        const x = (0.54 + random() * 0.4) * w;
        const y = (0.78 + random() * 0.16) * h;
        ctx.lineWidth = Math.max(0.45, Math.max(0.8, w / 1200));
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.quadraticCurveTo(x + 1.8, y + 5, x - 0.8, y + 10);
        ctx.stroke();
      }
      ctx.restore();
    }

    _birdPath(index) {
      const W = this.width, H = this.height;
      const paths = [
        [{ x: -0.07 * W, y: 0.35 * H }, { x: 0.12 * W, y: 0.18 * H }, { x: 0.43 * W, y: 0.29 * H }, { x: 1.08 * W, y: 0.16 * H }],
        [{ x: -0.05 * W, y: 0.24 * H }, { x: 0.20 * W, y: 0.08 * H }, { x: 0.55 * W, y: 0.19 * H }, { x: 1.10 * W, y: 0.10 * H }],
        [{ x: -0.09 * W, y: 0.43 * H }, { x: 0.18 * W, y: 0.30 * H }, { x: 0.52 * W, y: 0.38 * H }, { x: 1.07 * W, y: 0.25 * H }],
        [{ x: -0.06 * W, y: 0.18 * H }, { x: 0.23 * W, y: 0.04 * H }, { x: 0.61 * W, y: 0.14 * H }, { x: 1.09 * W, y: 0.06 * H }],
        [{ x: -0.08 * W, y: 0.30 * H }, { x: 0.14 * W, y: 0.20 * H }, { x: 0.48 * W, y: 0.27 * H }, { x: 1.08 * W, y: 0.19 * H }],
        [{ x: -0.1 * W, y: 0.47 * H }, { x: 0.16 * W, y: 0.32 * H }, { x: 0.53 * W, y: 0.41 * H }, { x: 1.1 * W, y: 0.28 * H }],
        [{ x: -0.04 * W, y: 0.14 * H }, { x: 0.29 * W, y: 0.015 * H }, { x: 0.67 * W, y: 0.1 * H }, { x: 1.1 * W, y: 0.04 * H }]
      ];
      return paths[index];
    }

    _drawBirds(timeSec) {
      if (timeSec < 3.85) return;
      const ctx = this.ctx;
      const birds = [
        { start: 3.9, duration: 4.35, size: 28, phase: 0.1, alpha: 0.94 },
        { start: 4.02, duration: 4.2, size: 23, phase: 1.3, alpha: 0.88 },
        { start: 4.14, duration: 4.05, size: 19, phase: 2.4, alpha: 0.82 },
        { start: 4.27, duration: 3.95, size: 17, phase: 0.8, alpha: 0.76 },
        { start: 4.4, duration: 3.85, size: 15, phase: 2.0, alpha: 0.7 },
        { start: 4.53, duration: 3.75, size: 13, phase: 3.1, alpha: 0.64 },
        { start: 4.66, duration: 3.65, size: 11, phase: 4.0, alpha: 0.58 }
      ];
      birds.forEach((b, i) => {
        const p = this._birdPath(i);
        const u = clamp((timeSec - b.start) / b.duration);
        if (u <= 0 || u >= 1) return;
        const pos = cubicPoint(...p, u);
        const tangent = cubicTangent(...p, u);
        const heading = Math.atan2(tangent.y, tangent.x);
        const flap = Math.sin((timeSec - b.start) * (Math.PI * 2 / 0.82) + b.phase);
        const wingLift = 0.48 + 0.38 * flap;
        const fade = smoothstep(0, 0.08, u) * (1 - smoothstep(0.88, 1, u));
        const size = b.size * Math.max(0.8, this.width / 1200);

        ctx.save();
        ctx.translate(pos.x, pos.y);
        ctx.rotate(heading);
        ctx.scale(size / 14, size / 14);
        ctx.globalAlpha = b.alpha * fade;
        ctx.fillStyle = '#292C27';
        ctx.strokeStyle = '#292C27';
        ctx.lineJoin = 'round';

        const wingSpread = 7.5 + wingLift * 6.5;

        // A calligraphic V silhouette reads as a distant bird at small sizes.
        ctx.globalAlpha *= 0.62;
        ctx.beginPath();
        ctx.moveTo(2.4, 0.2);
        ctx.bezierCurveTo(
          -2.2, -1.2,
          -8.2, -wingSpread * 0.55,
          -14.5, -wingSpread
        );
        ctx.bezierCurveTo(
          -10.4, -wingSpread * 0.42,
          -5.1, -0.4,
          2.4, 0.2
        );
        ctx.fill();

        ctx.beginPath();
        ctx.moveTo(2.2, 0.8);
        ctx.bezierCurveTo(
          -2.8, 1.9,
          -8.8, 4.4 + wingSpread * 0.25,
          -14.8, 5.1 + wingSpread * 0.48
        );
        ctx.bezierCurveTo(
          -9.7, 4.1 + wingSpread * 0.18,
          -4.3, 1.7,
          2.2, 0.8
        );
        ctx.fill();

        // Tiny body and long trailing feet keep the silhouette bird-like.
        ctx.beginPath();
        ctx.moveTo(-4.2, 0.3);
        ctx.quadraticCurveTo(0.5, -1.2, 5.8, 0);
        ctx.quadraticCurveTo(2.2, 1.5, -4.2, 0.3);
        ctx.closePath();
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(-4.2, 0.7);
        ctx.quadraticCurveTo(-8.8, 2.1, -12.3, 4.7);
        ctx.moveTo(-4.1, 1.1);
        ctx.quadraticCurveTo(-8.3, 3.2, -11.6, 6.1);
        ctx.stroke();
        ctx.restore();
      });
    }

    _drawWing(ctx, lift, factor) {
      ctx.save();
      // Curved, feathered wings read as a bird rather than a straight aircraft shape.
      ctx.rotate(-0.08 - lift * 0.52);
      ctx.scale(1, factor * (0.72 + 0.28 * lift));
      ctx.beginPath();
      ctx.moveTo(-0.7, -0.1);
      ctx.bezierCurveTo(-3.2, -4.5 * lift, -8.2, -8.3 * lift, -13.2, -7.7 * lift);
      ctx.bezierCurveTo(-11.6, -4.1 * lift, -8.4, -1.5 * lift, -4.2, 0.35);
      ctx.bezierCurveTo(-2.8, 0.7, -1.5, 0.45, -0.7, -0.1);
      ctx.closePath();
      ctx.fill();
      // Two small feather notches make the wing less like a flat triangle.
      ctx.globalAlpha *= 0.72;
      ctx.lineWidth = 0.5;
      ctx.beginPath();
      ctx.moveTo(-5.1, -0.5);
      ctx.quadraticCurveTo(-8.4, -2.8 * lift, -10.2, -5.2 * lift);
      ctx.moveTo(-3.8, -0.35);
      ctx.quadraticCurveTo(-6.2, -2.1 * lift, -7.5, -4.1 * lift);
      ctx.stroke();
      ctx.restore();
    }
  }

  global.InkWashTransition = InkWashTransition;
})(window);
