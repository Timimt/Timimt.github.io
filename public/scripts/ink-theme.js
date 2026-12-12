(() => {
  const root = document.documentElement;
  const inkToggle = document.querySelector("[data-ink-toggle]");
  const inkToggleLabel = document.querySelector("[data-ink-toggle-label]");
  const themeToggle = document.querySelector("[data-theme-toggle]");
  const canvas = document.querySelector("[data-ink-canvas]");
  const transitionPaper = document.querySelector("[data-ink-paper]");
  const overlay = document.querySelector("[data-ink-overlay]");
  const status = document.querySelector("[data-ink-status]");
  const cursor = document.querySelector("[data-ink-cursor]");

  if (
    !(inkToggle instanceof HTMLButtonElement) ||
    !(themeToggle instanceof HTMLButtonElement) ||
    !(canvas instanceof HTMLCanvasElement) ||
    !(transitionPaper instanceof HTMLElement) ||
    !(overlay instanceof HTMLElement) ||
    !(status instanceof HTMLElement)
  ) {
    return;
  }

  const VISUAL_STORAGE_KEY = "timimt-visual-theme";
  const THEME_STORAGE_KEY = "timimt-theme";
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const state = {
    busy: false,
    pointerFrame: 0,
    ink: null,
  };

  function syncControls() {
    const isInk = root.dataset.visualTheme === "ink";
    inkToggle.setAttribute("aria-pressed", String(isInk));
    inkToggle.setAttribute(
      "aria-label",
      isInk ? "返回原主題" : "切換為水墨主題",
    );
    inkToggle.title = isInk ? "返回原主題" : "切換為水墨主題";
    if (inkToggleLabel) {
      inkToggleLabel.textContent = isInk ? "返回原境" : "水墨入畫";
    }
    themeToggle.setAttribute(
      "aria-label",
      root.dataset.theme === "dark" ? "切換為淺色主題" : "切換為深色主題",
    );
    themeToggle.dataset.mode = root.dataset.theme === "dark" ? "dark" : "light";
  }

  function setBusy(busy) {
    state.busy = busy;
    inkToggle.disabled = busy;
    themeToggle.disabled = busy;
    overlay.setAttribute("aria-busy", String(busy));
  }

  function startOverlay(message) {
    transitionPaper.hidden = true;
    overlay.hidden = false;
    overlay.setAttribute("aria-hidden", "false");
    overlay.classList.remove("is-finishing");
    void overlay.offsetWidth;
    overlay.classList.add("is-running");
    document.body.classList.add("ink-transition-lock");
    status.textContent = message;
    setBusy(true);
  }

  function finishTransitionUi() {
    overlay.classList.remove("is-running", "is-finishing");
    overlay.hidden = true;
    overlay.setAttribute("aria-hidden", "true");
    document.body.classList.remove("ink-transition-lock");
    transitionPaper.hidden = true;
    setBusy(false);
  }

  function storeVisualTheme(value) {
    try {
      localStorage.setItem(VISUAL_STORAGE_KEY, value);
    } catch {
      // The theme remains usable when browser storage is unavailable.
    }
  }

  function commitInkTheme() {
    root.dataset.visualTheme = "ink";
    storeVisualTheme("ink");
    syncControls();
  }

  function commitPaperTheme() {
    root.dataset.visualTheme = "paper";
    storeVisualTheme("paper");
    syncControls();
  }

  function settleAsAmbient() {
    // The completed landscape stays behind the page as a fixed wash.
    canvas.style.zIndex = "0";
    canvas.style.pointerEvents = "none";
    canvas.style.opacity = "1";
  }

  function createTransition() {
    if (!window.InkWashTransition) {
      console.error("InkWashTransition failed to load.");
      return null;
    }

    return new window.InkWashTransition({
      canvas,
      zIndex: 4000,
      onComplete: commitInkTheme,
      onSettled: () => {
        settleAsAmbient();
        finishTransitionUi();
      },
      onExit: commitPaperTheme,
    });
  }

  function originFrom(element) {
    const rect = element.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  }

  function enterInkTheme() {
    if (state.busy) return;
    if (!state.ink) state.ink = createTransition();
    if (!state.ink) return;

    const origin = originFrom(inkToggle);
    startOverlay(reducedMotion.matches ? "正在套用水墨主題。" : "一硯之地，墨自筆尖生。");
    canvas.style.zIndex = "4000";
    canvas.style.pointerEvents = "none";
    canvas.style.opacity = "1";
    state.ink.start(origin);
    if (reducedMotion.matches) {
      settleAsAmbient();
      finishTransitionUi();
    }
  }

  function returnToPaperTheme() {
    if (state.busy) return;
    if (!state.ink) {
      commitPaperTheme();
      return;
    }
    const origin = originFrom(inkToggle);
    startOverlay(reducedMotion.matches ? "正在還原主題。" : "墨乾，紙還。");
    canvas.style.zIndex = "4000";
    canvas.style.opacity = "1";
    state.ink.fade(origin);
    // The exit fade is short; onExit swaps the palette and this timer clears
    // the overlay even if the canvas rAF is throttled in a background tab.
    window.setTimeout(() => {
      if (root.dataset.visualTheme === "paper") {
        state.ink.reset();
        finishTransitionUi();
      }
    }, 760);
  }

  inkToggle.addEventListener("click", () => {
    if (root.dataset.visualTheme === "ink") returnToPaperTheme();
    else enterInkTheme();
  });

  themeToggle.addEventListener("click", () => {
    if (state.busy) return;
    const nextTheme = root.dataset.theme === "dark" ? "light" : "dark";
    root.dataset.theme = nextTheme;
    try {
      localStorage.setItem(THEME_STORAGE_KEY, nextTheme);
    } catch {
      // The dark/light switch remains usable without browser storage.
    }
    syncControls();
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

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden || !state.pointerFrame) return;
    cancelAnimationFrame(state.pointerFrame);
    state.pointerFrame = 0;
  });

  window.InkThemeController = {
    deactivate() {
      state.ink?.reset();
      finishTransitionUi();
    },
    activateFinal() {
      if (!state.ink) state.ink = createTransition();
      if (!state.ink) return;
      root.dataset.visualTheme = "ink";
      storeVisualTheme("ink");
      canvas.style.display = "block";
      settleAsAmbient();
      state.ink.showFinal();
      syncControls();
    },
  };

  state.ink = createTransition();
  if (root.dataset.visualTheme === "ink" && state.ink) {
    canvas.style.display = "block";
    settleAsAmbient();
    state.ink.showFinal();
  } else {
    state.ink?.reset();
  }
  syncControls();
})();
