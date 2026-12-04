(() => {
  const root = document.documentElement;
  const toggle = document.querySelector("[data-theme-toggle]");
  const canvas = document.querySelector("[data-ink-canvas]");
  const overlay = document.querySelector("[data-ink-overlay]");
  const status = document.querySelector("[data-ink-status]");
  const cursor = document.querySelector("[data-ink-cursor]");

  if (
    !(toggle instanceof HTMLButtonElement) ||
    !(canvas instanceof HTMLCanvasElement) ||
    !(overlay instanceof HTMLElement) ||
    !(status instanceof HTMLElement)
  ) {
    return;
  }

  const VISUAL_STORAGE_KEY = "timimt-visual-theme";
  const THEME_STORAGE_KEY = "timimt-theme";
  const INK_BACKGROUND_OPACITY = "0.42";
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const state = {
    busy: false,
    pointerFrame: 0,
    ink: null,
  };

  function syncControls() {
    const isInk = root.dataset.visualTheme === "ink";
    toggle.dataset.mode = isInk ? "ink" : "paper";
    toggle.setAttribute("aria-pressed", String(isInk));
    toggle.setAttribute(
      "aria-label",
      isInk ? "返回米色主題" : "切換為水墨主題",
    );
    toggle.title = isInk ? "返回米色主題" : "切換為水墨主題";
  }

  function setBusy(busy) {
    state.busy = busy;
    toggle.disabled = busy;
    overlay.setAttribute("aria-busy", String(busy));
  }

  function finishTransitionUi() {
    overlay.classList.remove("is-running", "is-finishing");
    overlay.hidden = true;
    overlay.setAttribute("aria-hidden", "true");
    document.body.classList.remove("ink-transition-lock");
    setBusy(false);
  }

  function commitInkTheme() {
    root.dataset.theme = "ink";
    root.dataset.visualTheme = "ink";
    try {
      localStorage.setItem(VISUAL_STORAGE_KEY, "ink");
      localStorage.setItem(THEME_STORAGE_KEY, "ink");
    } catch {
      // The theme remains usable when browser storage is unavailable.
    }
    syncControls();
  }

  function commitPaperTheme() {
    root.dataset.theme = "light";
    root.dataset.visualTheme = "paper";
    try {
      localStorage.setItem(VISUAL_STORAGE_KEY, "paper");
      localStorage.setItem(THEME_STORAGE_KEY, "light");
    } catch {
      // The theme remains usable when browser storage is unavailable.
    }
    syncControls();
  }

  function finishInkTransition() {
    // Keep the completed ink landscape as the fixed background beneath content.
    canvas.style.zIndex = "0";
    canvas.style.pointerEvents = "none";
    canvas.style.opacity = INK_BACKGROUND_OPACITY;
    commitInkTheme();
    finishTransitionUi();
  }

  function createTransition() {
    if (!window.InkWashTransition) {
      console.error("InkWashTransition failed to load.");
      return null;
    }

    return new window.InkWashTransition({
      canvas,
      zIndex: 9999,
      duration: 7600,
      onComplete: finishInkTransition,
    });
  }

  function enterInkTheme() {
    if (state.busy) return;
    if (!state.ink) state.ink = createTransition();
    if (!state.ink) return;

    setBusy(true);
    overlay.hidden = false;
    overlay.setAttribute("aria-hidden", "false");
    overlay.classList.remove("is-finishing");
    void overlay.offsetWidth;
    overlay.classList.add("is-running");
    document.body.classList.add("ink-transition-lock");
    status.textContent = reducedMotion.matches
      ? "正在套用水墨主題。"
      : "墨落，山水生。";
    canvas.style.zIndex = "9999";
    state.ink.start();
  }

  function returnToPaperTheme() {
    if (state.busy) return;
    state.ink?.reset();
    finishTransitionUi();
    commitPaperTheme();
  }

  toggle.addEventListener("click", () => {
    if (root.dataset.visualTheme === "ink") returnToPaperTheme();
    else enterInkTheme();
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

  state.ink = createTransition();
  if (root.dataset.visualTheme === "ink" && state.ink) {
    canvas.style.zIndex = "0";
    state.ink.showFinal();
    canvas.style.opacity = INK_BACKGROUND_OPACITY;
  } else {
    state.ink?.reset();
  }
  syncControls();
})();
