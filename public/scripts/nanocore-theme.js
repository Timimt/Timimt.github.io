(() => {
  const root = document.documentElement;
  const toggle = document.querySelector("[data-nanocore-toggle]");
  const toggleLabel = document.querySelector("[data-nanocore-toggle-label]");
  const inkToggle = document.querySelector("[data-ink-toggle]");
  const themeToggle = document.querySelector("[data-theme-toggle]");

  if (!(toggle instanceof HTMLButtonElement)) return;

  const VISUAL_KEY = "timimt-visual-theme";
  const THEME_KEY = "timimt-theme";
  const RETURN_VISUAL_KEY = "timimt-nanocore-return-visual";
  const RETURN_THEME_KEY = "timimt-nanocore-return-theme";
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const state = {
    phase: "idle",
    progress: 0,
    committed: false,
    raf: 0,
    lastTime: 0,
    returnVisual: "paper",
    returnTheme: "light",
  };

  function readStorage(key, fallback) {
    try {
      return localStorage.getItem(key) ?? fallback;
    } catch {
      return fallback;
    }
  }

  function writeStorage(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch {
      // The transition remains functional without persistent storage.
    }
  }

  function syncControls() {
    const displayed = root.dataset.visualTheme === "nanocore";
    const busy = state.phase === "entering";
    toggle.setAttribute("aria-pressed", String(displayed));
    toggle.setAttribute(
      "aria-label",
      displayed ? "退出深空納米主題" : "切換為深空納米主題",
    );
    toggle.title = displayed ? "退出深空納米" : "切換為深空納米";
    if (toggleLabel) {
      toggleLabel.textContent = displayed ? "退出深空" : "深空納米";
    }
    toggle.disabled = false;
    if (inkToggle instanceof HTMLButtonElement) {
      inkToggle.disabled = state.phase === "entering" || state.phase === "exiting";
    }
    if (themeToggle instanceof HTMLButtonElement) {
      themeToggle.disabled = state.phase === "entering" || state.phase === "exiting";
    }
    toggle.setAttribute("aria-busy", String(busy));
  }

  function setProgress(progress) {
    state.progress = Math.max(0, Math.min(1, progress));
    root.style.setProperty("--nc-p", state.progress.toFixed(4));
    root.style.setProperty(
      "--nc-ink-opacity",
      ((1 - state.progress) * 0.72).toFixed(4),
    );
  }

  function rememberReturnTheme() {
    if (state.phase !== "idle" || root.dataset.visualTheme === "nanocore") return;
    state.returnVisual = root.dataset.visualTheme || "paper";
    state.returnTheme = root.dataset.theme || "light";
    writeStorage(RETURN_VISUAL_KEY, state.returnVisual);
    writeStorage(RETURN_THEME_KEY, state.returnTheme);
  }

  function commitNanocore() {
    if (state.committed) return;
    root.dataset.visualTheme = "nanocore";
    writeStorage(VISUAL_KEY, "nanocore");
    state.committed = true;
    syncControls();
  }

  function restoreOriginalTheme() {
    if (!state.committed && root.dataset.visualTheme !== "nanocore") return;
    root.dataset.visualTheme = state.returnVisual;
    root.dataset.theme = state.returnTheme;
    writeStorage(VISUAL_KEY, state.returnVisual);
    writeStorage(THEME_KEY, state.returnTheme);
    if (state.returnVisual === "ink") {
      window.InkThemeController?.activateFinal();
    } else {
      window.InkThemeController?.deactivate();
    }
    state.committed = false;
    syncControls();
  }

  function scheduleFrame() {
    cancelAnimationFrame(state.raf);
    state.lastTime = performance.now();
    state.raf = requestAnimationFrame(frame);
  }

  function frame(now) {
    const delta = Math.min(64, now - state.lastTime);
    state.lastTime = now;

    if (state.phase === "entering") {
      const duration = reducedMotion.matches ? 650 : 4500;
      setProgress(state.progress + delta / duration);
      if (state.progress >= 0.42) commitNanocore();
      if (state.progress >= 1) {
        setProgress(1);
        state.phase = "active";
        root.dataset.nanocorePhase = "active";
        window.InkThemeController?.deactivate();
        syncControls();
        return;
      }
    } else if (state.phase === "exiting") {
      const duration = reducedMotion.matches ? 620 : 4000;
      setProgress(state.progress - delta / duration);
      if (state.progress <= 0.56 && root.dataset.visualTheme === "nanocore") {
        restoreOriginalTheme();
      }
      if (state.progress <= 0) {
        setProgress(0);
        state.phase = "idle";
        state.committed = false;
        root.removeAttribute("data-nanocore-phase");
        syncControls();
        return;
      }
    } else {
      return;
    }
    state.raf = requestAnimationFrame(frame);
  }

  function enterNanocore() {
    if (state.phase === "entering" || state.phase === "active") return;
    if (state.phase === "idle") rememberReturnTheme();
    state.phase = "entering";
    root.dataset.nanocorePhase = "entering";
    if (state.progress <= 0) setProgress(0.001);
    syncControls();
    scheduleFrame();
  }

  function exitNanocore() {
    if (state.phase === "exiting") return;
    if (!state.committed && state.progress < 0.42) {
      state.phase = "exiting";
      root.dataset.nanocorePhase = "exiting";
      syncControls();
      scheduleFrame();
      return;
    }
    state.phase = "exiting";
    root.dataset.nanocorePhase = "exiting";
    if (state.progress >= 0.999) setProgress(1);
    syncControls();
    scheduleFrame();
  }

  toggle.addEventListener("click", () => {
    if (state.phase === "entering" || state.phase === "active") {
      exitNanocore();
    } else if (state.phase === "exiting") {
      enterNanocore();
    } else if (root.dataset.visualTheme === "nanocore") {
      exitNanocore();
    } else {
      enterNanocore();
    }
  });

  const initialTheme = readStorage(VISUAL_KEY, "paper");
  state.returnVisual = readStorage(RETURN_VISUAL_KEY, "paper");
  state.returnTheme = readStorage(RETURN_THEME_KEY, readStorage(THEME_KEY, "light"));
  if (initialTheme === "nanocore" || root.dataset.visualTheme === "nanocore") {
    state.phase = "active";
    state.committed = true;
    root.dataset.visualTheme = "nanocore";
    root.dataset.nanocorePhase = "active";
    setProgress(1);
  } else {
    setProgress(0);
    root.removeAttribute("data-nanocore-phase");
  }
  syncControls();

  window.NanocoreThemeController = {
    state: () => ({ ...state }),
    enter: enterNanocore,
    exit: exitNanocore,
  };
})();
