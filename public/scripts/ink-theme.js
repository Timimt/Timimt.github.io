(() => {
  const root = document.documentElement;
  const toggle = document.querySelector("[data-ink-toggle]");
  const toggleLabel = document.querySelector("[data-ink-toggle-label]");
  const overlay = document.querySelector("[data-ink-overlay]");
  const status = document.querySelector("[data-ink-status]");
  const cursor = document.querySelector("[data-ink-cursor]");
  const themeToggle = document.querySelector("[data-theme-toggle]");

  if (!toggle || !overlay || !status) return;

  const storageKey = "timimt-visual-theme";
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const timers = [];
  let busy = false;
  let pointerFrame = 0;
  let scrollFrame = 0;

  const clearTimers = () => {
    while (timers.length) window.clearTimeout(timers.pop());
  };

  const addTimer = (callback, delay) => {
    timers.push(window.setTimeout(callback, delay));
  };

  const syncControls = () => {
    const isInk = root.dataset.visualTheme === "ink";
    toggle.setAttribute("aria-pressed", String(isInk));
    toggle.setAttribute("aria-label", isInk ? "返回原始主題" : "切換為水墨主題");
    if (toggleLabel) toggleLabel.textContent = isInk ? "返回原境" : "水墨入畫";
    if (themeToggle) {
      themeToggle.hidden = isInk;
      themeToggle.setAttribute("aria-hidden", String(isInk));
    }
  };

  const setInkTheme = (enabled) => {
    root.dataset.visualTheme = enabled ? "ink" : "paper";
    try {
      localStorage.setItem(storageKey, enabled ? "ink" : "paper");
    } catch {
      // Theme switching still works when browser storage is unavailable.
    }
    syncControls();
  };

  const setStage = (stage) => {
    overlay.dataset.stage = String(stage);
    if (typeof stage === "number") {
      for (let index = 1; index <= stage; index += 1) {
        overlay.classList.add(`stage-${index}`);
      }
    } else {
      overlay.classList.add(`stage-${stage}`);
    }
  };

  const beginOverlay = (direction) => {
    clearTimers();
    busy = true;
    toggle.disabled = true;
    document.body.classList.add("ink-transition-lock");
    overlay.hidden = false;
    overlay.dataset.direction = direction;
    overlay.dataset.stage = "0";
    overlay.setAttribute("aria-hidden", "false");
    overlay.setAttribute("aria-busy", "true");
    overlay.classList.remove(
      "is-running",
      "is-finishing",
      "stage-1",
      "stage-2",
      "stage-3",
      "stage-4",
      "stage-5",
      "stage-6",
      "stage-return",
    );
    void overlay.offsetWidth;
    overlay.classList.add("is-running");
  };

  const finishOverlay = () => {
    overlay.classList.remove(
      "is-running",
      "is-finishing",
      "stage-1",
      "stage-2",
      "stage-3",
      "stage-4",
      "stage-5",
      "stage-6",
      "stage-return",
    );
    overlay.dataset.stage = "idle";
    overlay.setAttribute("aria-hidden", "true");
    overlay.setAttribute("aria-busy", "false");
    overlay.hidden = true;
    document.body.classList.remove("ink-transition-lock");
    toggle.disabled = false;
    busy = false;
    clearTimers();
  };

  const enterInk = () => {
    if (reducedMotion.matches) {
      setInkTheme(true);
      return;
    }

    beginOverlay("enter");
    status.textContent = "第一滴墨，落在紙上。";
    addTimer(() => { setStage(1); status.textContent = "墨正在宣紙上散開。"; }, 60);
    addTimer(() => { setStage(2); status.textContent = "第二滴墨落下。"; }, 820);
    addTimer(() => { setStage(3); status.textContent = "兩團墨色開始交融。"; }, 1750);
    addTimer(() => {
      setStage(4);
      status.textContent = "遠山與雲霧正在生成。";
    }, 3000);
    addTimer(() => {
      setStage(5);
      status.textContent = "飛鳥掠過山際。";
    }, 4050);
    addTimer(() => {
      setStage(6);
      setInkTheme(true);
      overlay.classList.add("is-finishing");
      status.textContent = "山水落成。";
    }, 5450);
    addTimer(finishOverlay, 6750);
  };

  const leaveInk = () => {
    if (reducedMotion.matches) {
      setInkTheme(false);
      return;
    }

    beginOverlay("leave");
    overlay.dataset.stage = "return";
    status.textContent = "收墨，回到原來的紙面。";
    addTimer(() => {
      setInkTheme(false);
      overlay.classList.add("is-finishing");
    }, 460);
    addTimer(finishOverlay, 1250);
  };

  toggle.addEventListener("click", () => {
    if (busy) return;
    if (root.dataset.visualTheme === "ink") leaveInk();
    else enterInk();
  });

  window.addEventListener("pointermove", (event) => {
    if (root.dataset.visualTheme !== "ink" || !cursor || event.pointerType === "touch") return;
    if (pointerFrame) return;
    pointerFrame = window.requestAnimationFrame(() => {
      root.style.setProperty("--ink-pointer-x", `${event.clientX}px`);
      root.style.setProperty("--ink-pointer-y", `${event.clientY}px`);
      pointerFrame = 0;
    });
  }, { passive: true });

  window.addEventListener("scroll", () => {
    if (root.dataset.visualTheme !== "ink" || scrollFrame) return;
    scrollFrame = window.requestAnimationFrame(() => {
      root.style.setProperty("--ink-scroll", String(Math.min(window.scrollY, 900)));
      scrollFrame = 0;
    });
  }, { passive: true });

  try {
    root.dataset.visualTheme = localStorage.getItem(storageKey) === "ink" ? "ink" : "paper";
  } catch {
    root.dataset.visualTheme = "paper";
  }
  overlay.hidden = true;
  syncControls();
})();
