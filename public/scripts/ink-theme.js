(() => {
  const TAU = Math.PI * 2;
  const root = document.documentElement;
  const toggle = document.querySelector("[data-ink-toggle]");
  const toggleLabel = document.querySelector("[data-ink-toggle-label]");
  const overlay = document.querySelector("[data-ink-overlay]");
  const transitionCanvas = document.querySelector("[data-ink-canvas]");
  const ambientCanvas = document.querySelector("[data-ink-ambient-canvas]");
  const status = document.querySelector("[data-ink-status]");
  const cursor = document.querySelector("[data-ink-cursor]");
  const themeToggle = document.querySelector("[data-theme-toggle]");

  if (
    !toggle ||
    !overlay ||
    !transitionCanvas ||
    !ambientCanvas ||
    !status
  ) {
    return;
  }

  const storageKey = "timimt-visual-theme";
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const state = {
    busy: false,
    frame: 0,
    start: 0,
    direction: "enter",
    themeChanged: false,
    pointerFrame: 0,
    scrollFrame: 0,
  };

  const clamp = (value, min = 0, max = 1) =>
    Math.min(max, Math.max(min, value));
  const lerp = (from, to, progress) => from + (to - from) * progress;
  const smoothstep = (edge0, edge1, value) => {
    const progress = clamp((value - edge0) / (edge1 - edge0));
    return progress * progress * (3 - 2 * progress);
  };
  const easeOutCubic = (value) => 1 - Math.pow(1 - clamp(value), 3);
  const easeInCubic = (value) => Math.pow(clamp(value), 3);

  function mulberry32(seed) {
    let value = seed >>> 0;
    return () => {
      value += 0x6d2b79f5;
      let result = value;
      result = Math.imul(result ^ (result >>> 15), result | 1);
      result ^= result + Math.imul(result ^ (result >>> 7), result | 61);
      return ((result ^ (result >>> 14)) >>> 0) / 4294967296;
    };
  }

  function cubicPoint(p0, p1, p2, p3, progress) {
    const inverse = 1 - progress;
    return {
      x:
        inverse ** 3 * p0.x +
        3 * inverse ** 2 * progress * p1.x +
        3 * inverse * progress ** 2 * p2.x +
        progress ** 3 * p3.x,
      y:
        inverse ** 3 * p0.y +
        3 * inverse ** 2 * progress * p1.y +
        3 * inverse * progress ** 2 * p2.y +
        progress ** 3 * p3.y,
    };
  }

  function createNoiseCanvas() {
    const canvas = document.createElement("canvas");
    canvas.width = 180;
    canvas.height = 180;
    const context = canvas.getContext("2d");
    const random = mulberry32(90421);
    const image = context.createImageData(canvas.width, canvas.height);
    for (let index = 0; index < image.data.length; index += 4) {
      const grain = Math.floor(random() * 45);
      image.data[index] = 42 + grain;
      image.data[index + 1] = 43 + grain;
      image.data[index + 2] = 39 + grain;
      image.data[index + 3] = 5 + Math.floor(random() * 15);
    }
    context.putImageData(image, 0, 0);
    context.lineWidth = 0.45;
    for (let index = 0; index < 48; index += 1) {
      const x = random() * canvas.width;
      const y = random() * canvas.height;
      context.strokeStyle = `rgba(74, 71, 62, ${0.018 + random() * 0.025})`;
      context.beginPath();
      context.moveTo(x, y);
      context.quadraticCurveTo(
        x + 4 + random() * 12,
        y - 1 + random() * 4,
        x + 11 + random() * 23,
        y + random() * 3,
      );
      context.stroke();
    }
    return canvas;
  }

  const noiseCanvas = createNoiseCanvas();
  const paperPatterns = new WeakMap();
  const view = {
    width: 0,
    height: 0,
    dpr: 1,
    transition: null,
    ambient: null,
  };

  function configureCanvas(canvas) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = window.innerWidth;
    const height = window.innerHeight;
    canvas.width = Math.max(1, Math.round(width * dpr));
    canvas.height = Math.max(1, Math.round(height * dpr));
    const context = canvas.getContext("2d");
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    return context;
  }

  function resizeCanvases() {
    view.width = window.innerWidth;
    view.height = window.innerHeight;
    view.dpr = Math.min(window.devicePixelRatio || 1, 2);
    view.transition = configureCanvas(transitionCanvas);
    view.ambient = configureCanvas(ambientCanvas);
    if (!state.busy && root.dataset.visualTheme === "ink") renderAmbient();
  }

  function paperPattern(context) {
    const cached = paperPatterns.get(context);
    if (cached) return cached;
    const pattern = context.createPattern(noiseCanvas, "repeat");
    if (pattern) pattern.setTransform(new DOMMatrix().scale(0.78, 0.78));
    paperPatterns.set(context, pattern);
    return pattern;
  }

  function drawPaper(context, alpha = 1) {
    context.save();
    context.fillStyle = `rgba(243, 240, 231, ${alpha})`;
    context.fillRect(0, 0, view.width, view.height);
    const pattern = paperPattern(context);
    if (pattern) {
      context.globalAlpha = 0.82 * alpha;
      context.fillStyle = pattern;
      context.fillRect(0, 0, view.width, view.height);
    }
    context.restore();
  }

  const drops = [
    {
      id: "first",
      startX: 0.32,
      startY: -0.04,
      impactX: 0.32,
      impactY: 0.37,
      startAt: 0.25,
      fallDuration: 0.75,
      impactAt: 1,
      sizeRatio: 0.021,
      seed: 811,
      tilt: -0.018,
      maxRadiusRatio: 0.38,
    },
    {
      id: "second",
      startX: 0.68,
      startY: -0.025,
      impactX: 0.66,
      impactY: 0.42,
      startAt: 0.8,
      fallDuration: 0.65,
      impactAt: 1.45,
      sizeRatio: 0.0175,
      seed: 1471,
      tilt: 0.024,
      maxRadiusRatio: 0.35,
    },
  ].map((drop) => {
    const random = mulberry32(drop.seed);
    const isCompact = window.innerWidth < 720;
    return {
      ...drop,
      splash: Array.from({ length: isCompact ? 7 : 10 }, (_, index) => ({
        angle:
          -0.2 +
          random() * (Math.PI * 1.42) +
          Math.sin(index * 2.47 + drop.seed) * 0.24,
        distance: 0.018 + random() * 0.065,
        life: 0.28 + random() * 0.34,
        width: 0.7 + random() * 2.2,
        curve: (random() - 0.5) * 0.045,
      })),
      specks: Array.from({ length: isCompact ? 12 : 19 }, () => ({
        angle: random() * TAU,
        distance: 1.04 + random() * 0.3,
        size: 0.4 + random() * 2.1,
        alpha: 0.12 + random() * 0.34,
      })),
    };
  });

  function makeMountainRange(config) {
    const random = mulberry32(config.seed);
    const points = [];
    const count = config.segments;
    for (let index = 0; index <= count; index += 1) {
      const progress = index / count;
      const envelope = 0.28 + Math.sin(progress * Math.PI) * 0.72;
      const height =
        config.peak *
        envelope *
        (0.32 + Math.pow(random(), 1.45) * 0.92);
      points.push({
        x: lerp(config.startX, config.endX, progress),
        y: config.baseY - height,
      });
    }
    const strokes = Array.from({ length: config.textureCount ?? 20 }, () => {
      const progress = random();
      return {
        x: lerp(config.startX, config.endX, progress),
        y: config.baseY - config.peak * (0.05 + random() * 0.68),
        length: 0.018 + random() * 0.055,
        drop: 0.012 + random() * 0.04,
        width: 0.5 + random() * 1.4,
        alpha: 0.06 + random() * 0.14,
        direction: random() > 0.5 ? 1 : -1,
      };
    });
    return { ...config, points, strokes };
  }

  const mountainRanges = [
    makeMountainRange({
      startX: -0.08,
      endX: 0.62,
      baseY: 0.69,
      peak: 0.2,
      segments: 8,
      seed: 201,
      appearAt: 2.55,
      duration: 1.05,
      color: "104, 107, 100",
      alpha: 0.26,
      ridge: "126, 128, 120",
      textureCount: 13,
    }),
    makeMountainRange({
      startX: 0.36,
      endX: 1.08,
      baseY: 0.68,
      peak: 0.23,
      segments: 8,
      seed: 211,
      appearAt: 2.72,
      duration: 1.08,
      color: "101, 104, 97",
      alpha: 0.3,
      ridge: "122, 124, 117",
      textureCount: 14,
    }),
    makeMountainRange({
      startX: -0.1,
      endX: 1.1,
      baseY: 0.8,
      peak: 0.23,
      segments: 10,
      seed: 307,
      appearAt: 3.18,
      duration: 1.22,
      color: "68, 71, 65",
      alpha: 0.56,
      ridge: "82, 85, 79",
      textureCount: 24,
    }),
    makeMountainRange({
      startX: -0.1,
      endX: 0.37,
      baseY: 0.92,
      peak: 0.16,
      segments: 6,
      seed: 409,
      appearAt: 3.55,
      duration: 1.08,
      color: "37, 40, 36",
      alpha: 0.78,
      ridge: "31, 34, 31",
      textureCount: 16,
    }),
    makeMountainRange({
      startX: 0.64,
      endX: 1.1,
      baseY: 0.93,
      peak: 0.18,
      segments: 6,
      seed: 433,
      appearAt: 3.68,
      duration: 1.05,
      color: "33, 36, 33",
      alpha: 0.8,
      ridge: "29, 32, 29",
      textureCount: 16,
    }),
  ];

  const waterLines = Array.from({ length: 8 }, (_, index) => ({
    y: 0.78 + index * 0.024,
    start: 0.03 + ((index * 0.17) % 0.38),
    length: 0.22 + ((index * 0.13) % 0.47),
    amplitude: 0.002 + (index % 3) * 0.0018,
    phase: index * 1.37,
    width: 0.7 + (index % 3) * 0.48,
    alpha: 0.18 + (index % 4) * 0.045,
  }));

  const birds = [
    {
      p0: { x: -0.08, y: 0.35 },
      p1: { x: 0.12, y: 0.18 },
      p2: { x: 0.43, y: 0.29 },
      p3: { x: 1.08, y: 0.16 },
      startAt: 4.45,
      duration: 3.7,
      size: 0.021,
      period: 0.82,
      phase: 0.1,
      alpha: 0.76,
    },
    {
      p0: { x: -0.05, y: 0.24 },
      p1: { x: 0.2, y: 0.08 },
      p2: { x: 0.55, y: 0.19 },
      p3: { x: 1.1, y: 0.1 },
      startAt: 4.58,
      duration: 4.1,
      size: 0.017,
      period: 0.9,
      phase: 1.3,
      alpha: 0.65,
    },
    {
      p0: { x: -0.08, y: 0.41 },
      p1: { x: 0.17, y: 0.24 },
      p2: { x: 0.46, y: 0.32 },
      p3: { x: 1.06, y: 0.21 },
      startAt: 4.72,
      duration: 3.45,
      size: 0.014,
      period: 0.74,
      phase: 2.4,
      alpha: 0.55,
    },
    {
      p0: { x: -0.04, y: 0.29 },
      p1: { x: 0.21, y: 0.15 },
      p2: { x: 0.51, y: 0.23 },
      p3: { x: 1.07, y: 0.13 },
      startAt: 4.88,
      duration: 4.35,
      size: 0.0115,
      period: 0.95,
      phase: 3.7,
      alpha: 0.44,
    },
    {
      p0: { x: -0.07, y: 0.22 },
      p1: { x: 0.16, y: 0.1 },
      p2: { x: 0.48, y: 0.16 },
      p3: { x: 1.08, y: 0.08 },
      startAt: 5.02,
      duration: 4.45,
      size: 0.009,
      period: 0.7,
      phase: 5.2,
      alpha: 0.36,
    },
  ];

  function traceSmoothRidge(context, points, width, height) {
    const scaled = points.map((point) => ({
      x: point.x * width,
      y: point.y * height,
    }));
    context.moveTo(scaled[0].x, scaled[0].y);
    for (let index = 0; index < scaled.length - 1; index += 1) {
      const previous = scaled[Math.max(0, index - 1)];
      const current = scaled[index];
      const next = scaled[index + 1];
      const after = scaled[Math.min(scaled.length - 1, index + 2)];
      context.bezierCurveTo(
        current.x + (next.x - previous.x) / 6,
        current.y + (next.y - previous.y) / 6,
        next.x - (after.x - current.x) / 6,
        next.y - (after.y - current.y) / 6,
        next.x,
        next.y,
      );
    }
  }

  function drawMountain(context, mountain, alpha, reveal, compact) {
    if (alpha <= 0 || reveal <= 0) return;
    context.save();
    context.beginPath();
    context.rect(0, 0, view.width * reveal, view.height);
    context.clip();
    context.globalAlpha = alpha;

    context.beginPath();
    traceSmoothRidge(context, mountain.points, view.width, view.height);
    context.lineTo(view.width * (mountain.endX + 0.04), view.height);
    context.lineTo(view.width * (mountain.startX - 0.04), view.height);
    context.closePath();
    const gradient = context.createLinearGradient(
      0,
      view.height * (mountain.baseY - mountain.peak),
      0,
      view.height * (mountain.baseY + 0.06),
    );
    gradient.addColorStop(0, `rgba(${mountain.color}, ${mountain.alpha})`);
    gradient.addColorStop(0.72, `rgba(${mountain.color}, ${mountain.alpha * 0.58})`);
    gradient.addColorStop(1, `rgba(${mountain.color}, 0.015)`);
    context.fillStyle = gradient;
    context.fill();

    context.beginPath();
    traceSmoothRidge(context, mountain.points, view.width, view.height);
    context.strokeStyle = `rgba(${mountain.ridge}, ${compact ? 0.2 : 0.3})`;
    context.lineWidth = compact ? 1.1 : 1.7;
    context.stroke();

    context.clip();
    for (const stroke of mountain.strokes) {
      context.beginPath();
      context.moveTo(
        stroke.x * view.width,
        stroke.y * view.height,
      );
      context.quadraticCurveTo(
        (stroke.x + stroke.length * 0.42 * stroke.direction) * view.width,
        (stroke.y + stroke.drop * 0.5) * view.height,
        (stroke.x + stroke.length * stroke.direction) * view.width,
        (stroke.y + stroke.drop) * view.height,
      );
      context.strokeStyle = `rgba(${mountain.ridge}, ${stroke.alpha})`;
      context.lineWidth = stroke.width;
      context.stroke();
    }
    context.restore();
  }

  function drawDropShape(context, width, height) {
    context.beginPath();
    context.moveTo(0, -height * 0.53);
    context.bezierCurveTo(
      width * 0.19,
      -height * 0.25,
      width * 0.53,
      height * 0.04,
      width * 0.48,
      height * 0.28,
    );
    context.bezierCurveTo(
      width * 0.4,
      height * 0.56,
      -width * 0.4,
      height * 0.56,
      -width * 0.48,
      height * 0.28,
    );
    context.bezierCurveTo(
      -width * 0.53,
      height * 0.04,
      -width * 0.19,
      -height * 0.25,
      0,
      -height * 0.53,
    );
    context.closePath();
  }

  function drawDrop(context, drop, time) {
    const startY = drop.startY * view.height;
    const impactY = drop.impactY * view.height;
    const size = Math.min(view.width, view.height) * drop.sizeRatio;
    const fallProgress = (time - drop.startAt) / drop.fallDuration;

    if (fallProgress <= 0) return;
    context.save();
    context.translate(
      lerp(drop.startX, drop.impactX, clamp(fallProgress)) * view.width,
      lerp(startY, impactY, easeInCubic(fallProgress)),
    );

    if (fallProgress < 1) {
      const velocityStretch = 1 + fallProgress * 0.16;
      context.rotate(drop.tilt * Math.sin(fallProgress * Math.PI));
      context.scale(1 / Math.sqrt(velocityStretch), velocityStretch);
      context.globalAlpha = smoothstep(0, 0.08, fallProgress);
      context.fillStyle = "#191b18";
      context.shadowColor = "rgba(24, 25, 22, 0.18)";
      context.shadowBlur = size * 0.45;
      drawDropShape(context, size, size * 2.08);
      context.fill();
    } else {
      const impactAge = time - drop.impactAt;
      if (impactAge > 0.24) {
        context.restore();
        return;
      }
      let scaleX = 1;
      let scaleY = 1;
      if (impactAge <= 0.082) {
        const progress = impactAge / 0.082;
        scaleX = lerp(1, 1.35, progress);
        scaleY = lerp(1, 0.55, progress);
      } else if (impactAge <= 0.17) {
        const progress = (impactAge - 0.082) / 0.088;
        scaleX = lerp(1.35, 0.95, progress);
        scaleY = lerp(0.55, 1.1, progress);
      } else {
        const progress = (impactAge - 0.17) / 0.07;
        scaleX = lerp(0.95, 1, progress);
        scaleY = lerp(1.1, 1, progress);
      }
      context.globalAlpha = 0.9 * (1 - smoothstep(0.1, 0.24, impactAge));
      context.scale(scaleX, scaleY);
      context.fillStyle = "#191b18";
      drawDropShape(context, size, size * 1.15);
      context.fill();
    }
    context.restore();
  }

  function drawSplash(context, drop, time) {
    const age = time - drop.impactAt;
    if (age < 0 || age > 0.68) return;
    const originX = drop.impactX * view.width;
    const originY = drop.impactY * view.height;
    const scale = Math.min(view.width, view.height);

    context.save();
    context.globalCompositeOperation = "multiply";
    for (const streak of drop.splash) {
      const progress = clamp(age / streak.life);
      if (progress >= 1) continue;
      const distance =
        streak.distance * scale * easeOutCubic(progress);
      const x = originX + Math.cos(streak.angle) * distance;
      const y = originY + Math.sin(streak.angle) * distance * 0.72;
      const controlX =
        originX +
        Math.cos(streak.angle) * distance * 0.5 -
        Math.sin(streak.angle) * streak.curve * scale;
      const controlY =
        originY +
        Math.sin(streak.angle) * distance * 0.34 +
        Math.cos(streak.angle) * streak.curve * scale;
      context.globalAlpha = (1 - progress) * 0.58;
      context.strokeStyle = "#252824";
      context.lineWidth = streak.width * (1 - progress * 0.72);
      context.lineCap = "round";
      context.beginPath();
      context.moveTo(originX, originY);
      context.quadraticCurveTo(controlX, controlY, x, y);
      context.stroke();
      if (progress > 0.28 && progress < 0.82) {
        context.globalAlpha = (1 - progress) * 0.42;
        context.beginPath();
        context.arc(x, y, streak.width * 0.46, 0, TAU);
        context.fillStyle = "#292c28";
        context.fill();
      }
    }
    context.restore();
  }

  function bloomRadius(drop, time) {
    const elapsed = Math.max(0, time - drop.impactAt);
    const initialRadius = view.width * 0.012;
    const diffusion = 0.006 * view.width * view.width;
    const maxRadius = view.width * drop.maxRadiusRatio;
    return Math.min(
      maxRadius,
      Math.sqrt(initialRadius * initialRadius + 4 * diffusion * elapsed),
    );
  }

  function bloomBoundary(drop, angle, elapsed, layer) {
    const phase = drop.seed * 0.017;
    return (
      1 +
      0.078 * Math.sin(3 * angle + phase + elapsed * 0.13 + layer * 0.4) +
      0.042 *
        Math.sin(
          7 * angle + phase * 1.7 + elapsed * 0.08 + layer * 1.1,
        ) +
      0.024 * Math.sin(13 * angle + phase * 2.4 - elapsed * 0.05) +
      0.012 * Math.sin(23 * angle + phase * 3.1 + elapsed * 0.03)
    );
  }

  function traceBloom(context, drop, centerX, centerY, radius, elapsed, layer) {
    const segments = window.innerWidth < 720 ? 92 : 144;
    context.beginPath();
    for (let index = 0; index < segments; index += 1) {
      const angle = (index / segments) * TAU;
      const boundary = bloomBoundary(drop, angle, elapsed, layer);
      const x = centerX + Math.cos(angle) * radius * boundary;
      const y = centerY + Math.sin(angle) * radius * boundary * 0.94;
      if (index === 0) context.moveTo(x, y);
      else context.lineTo(x, y);
    }
    context.closePath();
  }

  function drawInkBloom(context, drop, time) {
    const elapsed = time - drop.impactAt;
    if (elapsed < 0) return;
    const radius = bloomRadius(drop, time);
    const centerX = drop.impactX * view.width;
    const centerY = drop.impactY * view.height;
    const fade = 1 - smoothstep(2.55, 3.85, time) * 0.78;

    context.save();
    context.globalCompositeOperation = "multiply";
    context.globalAlpha = fade;

    traceBloom(
      context,
      drop,
      centerX,
      centerY,
      radius * 1.18,
      elapsed,
      2,
    );
    context.fillStyle = "rgba(62, 65, 60, 0.055)";
    context.fill();

    traceBloom(context, drop, centerX, centerY, radius, elapsed, 0);
    const gradient = context.createRadialGradient(
      centerX,
      centerY,
      0,
      centerX,
      centerY,
      radius,
    );
    gradient.addColorStop(0, "rgba(12, 15, 13, 0.96)");
    gradient.addColorStop(0.2, "rgba(18, 21, 18, 0.88)");
    gradient.addColorStop(0.52, "rgba(34, 38, 34, 0.62)");
    gradient.addColorStop(0.8, "rgba(55, 58, 53, 0.25)");
    gradient.addColorStop(0.94, "rgba(64, 66, 60, 0.08)");
    gradient.addColorStop(1, "rgba(64, 66, 60, 0)");
    context.fillStyle = gradient;
    context.fill();

    if (radius > view.width * 0.035) {
      const branchRandom = mulberry32(drop.seed + 77);
      for (let index = 0; index < 14; index += 1) {
        const angle = branchRandom() * TAU;
        const boundary = bloomBoundary(drop, angle, elapsed, 0);
        const originX =
          centerX + Math.cos(angle) * radius * boundary * 0.88;
        const originY =
          centerY + Math.sin(angle) * radius * boundary * 0.82;
        const reach = radius * (0.035 + branchRandom() * 0.13);
        const bend = (branchRandom() - 0.5) * reach * 0.8;
        context.globalAlpha = fade * (0.08 + branchRandom() * 0.13);
        context.strokeStyle = "#30342f";
        context.lineWidth = 0.45 + branchRandom() * 1.25;
        context.lineCap = "round";
        context.beginPath();
        context.moveTo(originX, originY);
        context.quadraticCurveTo(
          originX + Math.cos(angle) * reach * 0.55 - Math.sin(angle) * bend,
          originY + Math.sin(angle) * reach * 0.42 + Math.cos(angle) * bend,
          originX + Math.cos(angle) * reach,
          originY + Math.sin(angle) * reach * 0.74,
        );
        context.stroke();
      }
    }

    if (elapsed > 0.22) {
      for (const speck of drop.specks) {
        const distance =
          radius * speck.distance +
          Math.sin(elapsed * 0.55 + speck.angle) * 2.2;
        const x = centerX + Math.cos(speck.angle) * distance;
        const y = centerY + Math.sin(speck.angle) * distance * 0.88;
        context.globalAlpha = fade * speck.alpha;
        context.fillStyle = "#2b2f2a";
        context.beginPath();
        context.arc(x, y, speck.size, 0, TAU);
        context.fill();
      }
    }
    context.restore();
  }

  function drawFog(context, time, amount, ambient) {
    if (amount <= 0) return;
    const fogBanks = [
      { x: 0.12, y: 0.61, rx: 0.23, ry: 0.06, speed: 0.25, phase: 0.2 },
      { x: 0.49, y: 0.57, rx: 0.27, ry: 0.07, speed: 0.2, phase: 1.7 },
      { x: 0.82, y: 0.68, rx: 0.22, ry: 0.055, speed: 0.29, phase: 3.4 },
    ];
    context.save();
    for (const [index, bank] of fogBanks.entries()) {
      const drift = Math.sin(time * bank.speed + bank.phase) * 17;
      const x = bank.x * view.width + drift;
      const y = bank.y * view.height;
      context.save();
      context.translate(x, y);
      context.scale(1, bank.ry / bank.rx);
      const gradient = context.createRadialGradient(0, 0, 0, 0, 0, bank.rx * view.width);
      gradient.addColorStop(0, `rgba(247, 244, 235, ${0.3 * amount})`);
      gradient.addColorStop(0.58, `rgba(243, 240, 231, ${0.17 * amount})`);
      gradient.addColorStop(1, "rgba(243, 240, 231, 0)");
      context.fillStyle = gradient;
      context.beginPath();
      context.arc(0, 0, bank.rx * view.width, 0, TAU);
      context.fill();
      context.restore();

      context.globalAlpha = 0.24 * amount;
      context.strokeStyle = ambient ? "#e8e4d9" : "#f6f2e8";
      context.lineWidth = 18 + index * 3;
      context.lineCap = "round";
      context.beginPath();
      context.moveTo(x - bank.rx * view.width * 0.78, y + 8);
      context.bezierCurveTo(
        x - bank.rx * view.width * 0.34,
        y - 8,
        x + bank.rx * view.width * 0.2,
        y + 12,
        x + bank.rx * view.width * 0.76,
        y - 4,
      );
      context.stroke();
    }
    context.restore();
  }

  function drawWater(context, time, amount) {
    if (amount <= 0) return;
    context.save();
    context.globalAlpha = amount;
    for (const line of waterLines) {
      const startX = line.start * view.width;
      const endX = Math.min(view.width, startX + line.length * view.width);
      const baseY = line.y * view.height;
      context.beginPath();
      for (let x = startX; x <= endX; x += 12) {
        const progress = (x - startX) / Math.max(1, endX - startX);
        const envelope = Math.sin(progress * Math.PI);
        const y =
          baseY +
          Math.sin(x * 0.014 + line.phase + time * 0.12) *
            line.amplitude *
            view.height *
            envelope +
          Math.sin(x * 0.004 + line.phase * 0.7) *
            line.amplitude *
            view.height *
            0.55;
        if (x === startX) context.moveTo(x, y);
        else context.lineTo(x, y);
      }
      context.strokeStyle = `rgba(52, 56, 50, ${line.alpha})`;
      context.lineWidth = line.width;
      context.lineCap = "round";
      context.stroke();
    }
    context.globalAlpha = amount * 0.17;
    context.fillStyle = "#3c403b";
    for (let index = 0; index < 9; index += 1) {
      const x = view.width * (0.12 + index * 0.093);
      const y = view.height * (0.8 + (index % 3) * 0.032);
      context.beginPath();
      context.ellipse(
        x,
        y,
        view.width * 0.025,
        view.height * 0.0017,
        -0.02,
        0,
        TAU,
      );
      context.fill();
    }
    context.restore();
  }

  function drawBird(context, bird, time) {
    const progress = (time - bird.startAt) / bird.duration;
    if (progress < 0 || progress > 1) return;
    const position = cubicPoint(
      bird.p0,
      bird.p1,
      bird.p2,
      bird.p3,
      progress,
    );
    const ahead = cubicPoint(
      bird.p0,
      bird.p1,
      bird.p2,
      bird.p3,
      Math.min(1, progress + 0.006),
    );
    const angle = Math.atan2(
      (ahead.y - position.y) * view.height,
      (ahead.x - position.x) * view.width,
    );
    const size = Math.min(view.width, view.height) * bird.size;
    const flap = Math.sin(
      ((time + bird.phase) / bird.period) * TAU,
    );
    const fade =
      smoothstep(0, 0.08, progress) *
      (1 - smoothstep(0.85, 1, progress));

    context.save();
    context.translate(position.x * view.width, position.y * view.height);
    context.rotate(angle * 0.22);
    context.scale(size / 18, size / 18);
    context.globalAlpha = fade * bird.alpha;
    context.fillStyle = "#30332e";

    context.save();
    context.rotate(-0.08 - flap * 0.26);
    context.scale(1, 0.68 + Math.abs(flap) * 0.43);
    context.beginPath();
    context.moveTo(1, 1);
    context.bezierCurveTo(-4, -5, -11, -9, -20, -7);
    context.bezierCurveTo(-15, -1, -9, 4, -2, 5);
    context.closePath();
    context.fill();
    context.restore();

    context.save();
    context.rotate(0.08 + flap * 0.26);
    context.scale(1, 0.68 + Math.abs(flap) * 0.43);
    context.beginPath();
    context.moveTo(-1, 1);
    context.bezierCurveTo(4, -5, 11, -9, 20, -7);
    context.bezierCurveTo(15, -1, 9, 4, 2, 5);
    context.closePath();
    context.fill();
    context.restore();

    context.beginPath();
    context.moveTo(-7, 3);
    context.bezierCurveTo(-2, -2, 5, -2, 9, 3);
    context.bezierCurveTo(4, 6, -2, 6, -7, 3);
    context.fill();
    context.beginPath();
    context.moveTo(-7, 3);
    context.lineTo(-12, 5);
    context.lineTo(-7, 5.5);
    context.closePath();
    context.fill();
    context.restore();
  }

  function drawSignature(context) {
    context.save();
    context.globalAlpha = 0.72;
    context.fillStyle = "#383b36";
    context.font = `${Math.max(14, Math.min(view.width, view.height) * 0.018)}px "Noto Serif TC", "Songti TC", serif`;
    context.textAlign = "right";
    context.fillText(
      "山水有清音",
      view.width * 0.88,
      view.height * 0.25,
    );
    const sealSize = Math.max(34, Math.min(view.width, view.height) * 0.046);
    const sealX = view.width * 0.88 - sealSize * 0.5;
    const sealY = view.height * 0.27;
    context.strokeStyle = "rgba(166, 60, 50, 0.78)";
    context.lineWidth = 2;
    context.strokeRect(sealX, sealY, sealSize, sealSize);
    context.fillStyle = "rgba(166, 60, 50, 0.86)";
    context.font = `${sealSize * 0.52}px "Noto Serif TC", serif`;
    context.textAlign = "center";
    context.fillText("墨", sealX + sealSize / 2, sealY + sealSize * 0.69);
    context.restore();
  }

  function drawLandscape(context, time, ambient = false) {
    const compact = window.innerWidth < 720;
    for (const mountain of mountainRanges) {
      const reveal = ambient
        ? 1
        : smoothstep(mountain.appearAt, mountain.appearAt + mountain.duration, time);
      const visible = ambient ? 1 : 1 - smoothstep(6.15, 6.65, time) * 0.42;
      drawMountain(
        context,
        mountain,
        reveal * visible * (ambient ? 0.48 : 1),
        reveal,
        compact,
      );
    }

    const fogAmount = ambient ? 0.82 : smoothstep(3.55, 4.65, time);
    drawFog(context, time, fogAmount, ambient);
    drawWater(context, time, ambient ? 0.82 : smoothstep(3.6, 4.75, time));

    if (!ambient && time >= 4.9) drawSignature(context);

    if (!ambient) {
      for (const bird of birds) {
        drawBird(context, bird, time);
      }
    }
  }

  function clearCanvas(context) {
    context.clearRect(0, 0, view.width, view.height);
  }

  function drawTransition(time) {
    const context = view.transition;
    if (!context) return;
    clearCanvas(context);
    drawPaper(context, smoothstep(0, 0.25, time));
    if (smoothstep(0, 0.25, time) <= 0) return;

    for (const drop of drops) drawInkBloom(context, drop, time);
    for (const drop of drops) drawSplash(context, drop, time);
    drawLandscape(context, time);
    for (const drop of drops) drawDrop(context, drop, time);
  }

  function drawReturn(progress) {
    const context = view.transition;
    if (!context) return;
    clearCanvas(context);
    const veil =
      smoothstep(0, 0.25, progress) *
      (1 - smoothstep(0.58, 1, progress));
    drawPaper(context, veil);
    if (veil <= 0) return;

    const radius =
      Math.min(view.width, view.height) *
      lerp(0.46, 0.035, easeInCubic(progress));
    const centerX = view.width * 0.5;
    const centerY = view.height * 0.43;
    context.save();
    context.globalAlpha = (1 - progress) * 0.58;
    context.globalCompositeOperation = "multiply";
    context.beginPath();
    const loop = window.innerWidth < 720 ? 80 : 120;
    for (let index = 0; index < loop; index += 1) {
      const angle = (index / loop) * TAU;
      const noise =
        1 +
        0.07 * Math.sin(angle * 3 + 0.7) +
        0.034 * Math.sin(angle * 7 + progress * 1.8);
      const x = centerX + Math.cos(angle) * radius * noise;
      const y = centerY + Math.sin(angle) * radius * noise * 0.78;
      if (index === 0) context.moveTo(x, y);
      else context.lineTo(x, y);
    }
    context.closePath();
    const wash = context.createRadialGradient(
      centerX,
      centerY,
      0,
      centerX,
      centerY,
      radius,
    );
    wash.addColorStop(0, "rgba(19, 22, 19, 0.82)");
    wash.addColorStop(0.52, "rgba(40, 43, 39, 0.35)");
    wash.addColorStop(1, "rgba(65, 67, 61, 0)");
    context.fillStyle = wash;
    context.fill();
    context.restore();
  }

  function renderAmbient() {
    const context = view.ambient;
    if (!context) return;
    clearCanvas(context);
    context.save();
    context.globalAlpha = 0.92;
    drawLandscape(context, 6.15, true);
    context.restore();
  }

  function syncControls() {
    const isInk = root.dataset.visualTheme === "ink";
    toggle.setAttribute("aria-pressed", String(isInk));
    toggle.setAttribute("aria-label", isInk ? "返回原始主題" : "切換為水墨主題");
    if (toggleLabel) toggleLabel.textContent = isInk ? "返回原境" : "水墨入畫";
    if (themeToggle) {
      themeToggle.hidden = isInk;
      themeToggle.setAttribute("aria-hidden", String(isInk));
    }
  }

  function setInkTheme(enabled) {
    root.dataset.visualTheme = enabled ? "ink" : "paper";
    try {
      localStorage.setItem(storageKey, enabled ? "ink" : "paper");
    } catch {
      // Theme switching remains available without persistent browser storage.
    }
    syncControls();
  }

  function beginTransition(direction) {
    state.busy = true;
    state.direction = direction;
    state.themeChanged = false;
    toggle.disabled = true;
    document.body.classList.add("ink-transition-lock");
    overlay.hidden = false;
    overlay.setAttribute("aria-hidden", "false");
    overlay.setAttribute("aria-busy", "true");
    overlay.classList.remove("is-running", "is-finishing");
    void overlay.offsetWidth;
    overlay.classList.add("is-running");
  }

  function finishTransition() {
    cancelAnimationFrame(state.frame);
    state.frame = 0;
    state.busy = false;
    overlay.classList.remove("is-running", "is-finishing");
    overlay.hidden = true;
    overlay.setAttribute("aria-hidden", "true");
    overlay.setAttribute("aria-busy", "false");
    document.body.classList.remove("ink-transition-lock");
    toggle.disabled = false;
  }

  function statusForTime(time) {
    if (time < 0.8) return "第一滴墨正從上方落下。";
    if (time < 1.45) return "第二滴墨隨之落下。";
    if (time < 2.6) return "墨在宣紙纖維間滲開並彼此融合。";
    if (time < 3.6) return "遠山從淡墨中浮現。";
    if (time < 4.4) return "中景與近景山勢逐漸成形。";
    if (time < 5.5) return "飛鳥從山谷間掠過。";
    if (time < 6.05) return "雲霧與水面沉入留白。";
    return "山水落成。";
  }

  function enterInk() {
    if (reducedMotion.matches) {
      setInkTheme(true);
      renderAmbient();
      return;
    }

    beginTransition("enter");
    renderAmbient();
    state.start = performance.now();
    const frame = (now) => {
      const time = (now - state.start) / 1000;
      drawTransition(time);
      status.textContent = statusForTime(time);

      if (time >= 5.8 && !state.themeChanged) {
        state.themeChanged = true;
        setInkTheme(true);
        overlay.classList.add("is-finishing");
      }
      if (time >= 6.65) {
        finishTransition();
      } else {
        state.frame = requestAnimationFrame(frame);
      }
    };
    state.frame = requestAnimationFrame(frame);
  }

  function leaveInk() {
    if (reducedMotion.matches) {
      setInkTheme(false);
      return;
    }

    beginTransition("leave");
    status.textContent = "收墨，讓紙面回到原境。";
    state.start = performance.now();
    const frame = (now) => {
      const time = (now - state.start) / 1000;
      const progress = clamp(time / 1.15);
      drawReturn(progress);
      if (progress >= 0.4 && !state.themeChanged) {
        state.themeChanged = true;
        setInkTheme(false);
      }
      if (progress >= 1) {
        finishTransition();
      } else {
        state.frame = requestAnimationFrame(frame);
      }
    };
    state.frame = requestAnimationFrame(frame);
  }

  toggle.addEventListener("click", () => {
    if (state.busy) return;
    if (root.dataset.visualTheme === "ink") leaveInk();
    else enterInk();
  });

  window.addEventListener(
    "pointermove",
    (event) => {
      if (
        root.dataset.visualTheme !== "ink" ||
        !cursor ||
        event.pointerType === "touch" ||
        state.pointerFrame
      ) {
        return;
      }
      state.pointerFrame = requestAnimationFrame(() => {
        root.style.setProperty("--ink-pointer-x", `${event.clientX}px`);
        root.style.setProperty("--ink-pointer-y", `${event.clientY}px`);
        state.pointerFrame = 0;
      });
    },
    { passive: true },
  );

  window.addEventListener(
    "scroll",
    () => {
      if (root.dataset.visualTheme !== "ink" || state.scrollFrame) return;
      state.scrollFrame = requestAnimationFrame(() => {
        root.style.setProperty(
          "--ink-scroll",
          String(Math.min(window.scrollY, 900)),
        );
        state.scrollFrame = 0;
      });
    },
    { passive: true },
  );

  let resizeTimer = 0;
  window.addEventListener("resize", () => {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(resizeCanvases, 120);
  });

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      state.pointerFrame && cancelAnimationFrame(state.pointerFrame);
      state.scrollFrame && cancelAnimationFrame(state.scrollFrame);
      state.pointerFrame = 0;
      state.scrollFrame = 0;
    }
  });

  resizeCanvases();
  syncControls();
  if (root.dataset.visualTheme === "ink") renderAmbient();
})();
