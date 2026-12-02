/** Phone layout: bottom sheet in portrait, slim drawer in landscape, fullscreen play. */

export type Sheet = "collapsed" | "half" | "full";

const MQ = "(max-width: 767px), (max-height: 540px) and (max-width: 1024px)";

export function isMobile(): boolean {
  return window.matchMedia(MQ).matches;
}

export function isLandscape(): boolean {
  return window.matchMedia("(orientation: landscape)").matches;
}

export function isIOS(): boolean {
  const ua = navigator.userAgent;
  return /iP(hone|ad|od)/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

export function isFullscreen(): boolean {
  return Boolean(document.fullscreenElement) || (window.navigator as Navigator & { standalone?: boolean }).standalone === true;
}

async function requestFsAndLandscape(): Promise<void> {
  try {
    const root = document.documentElement;
    if (!document.fullscreenElement && root.requestFullscreen) await root.requestFullscreen();
  } catch {
    /* iOS Safari: element fullscreen is not available */
  }
  try {
    const o = screen.orientation as ScreenOrientation & { lock?: (m: string) => Promise<void> };
    if (o && typeof o.lock === "function") await o.lock("landscape");
  } catch {
    /* iOS and many desktops do not allow orientation lock */
  }
}

async function exitFs(): Promise<void> {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
  } catch {
    /* already exited */
  }
}

export interface MobileApi {
  setSheet: (s: Sheet) => void;
  sheet: () => Sheet;
  enterFullscreen: () => Promise<void>;
  exitFullscreen: () => Promise<void>;
  dismissGate: () => void;
}

export function initMobile(onResize: () => void): MobileApi {
  const panel = document.getElementById("panel")!;
  const handle = document.getElementById("sheet-handle") as HTMLButtonElement;
  const gate = document.getElementById("play-gate")!;
  const playFs = document.getElementById("play-fs") as HTMLButtonElement;
  const playSkip = document.getElementById("play-skip") as HTMLButtonElement;
  const hint = document.getElementById("rotate-hint")!;
  const hintDismiss = document.getElementById("rotate-dismiss") as HTMLButtonElement;
  const fsBtn = document.getElementById("view-fs") as HTMLButtonElement | null;

  let sheet: Sheet = "collapsed";
  let hintGone = false;

  const setSheet = (s: Sheet): void => {
    sheet = s;
    panel.dataset.sheet = s;
    handle.setAttribute("aria-expanded", s === "collapsed" ? "false" : "true");
    handle.querySelector(".sheet-handle-label")!.textContent = s === "collapsed" ? "Menu" : "Close";
    onResize();
  };

  const cycle = (): void => {
    setSheet(sheet === "collapsed" ? "half" : sheet === "half" ? "full" : "collapsed");
  };

  const snapFromDrag = (delta: number, vertical: boolean): void => {
    // delta: positive means opening (up in portrait, left in landscape)
    const size = vertical ? window.innerHeight : window.innerWidth;
    const t = size * 0.12;
    if (delta > t) setSheet(sheet === "collapsed" ? "half" : "full");
    else if (delta < -t) setSheet(sheet === "full" ? "half" : "collapsed");
  };

  // Drag the handle to resize the sheet. A tap with almost no movement cycles.
  let drag: { x: number; y: number; id: number } | null = null;
  handle.addEventListener("pointerdown", (e) => {
    if (!isMobile()) return;
    drag = { x: e.clientX, y: e.clientY, id: e.pointerId };
    try { handle.setPointerCapture(e.pointerId); } catch { /* */ }
    e.preventDefault();
  });
  handle.addEventListener("pointerup", (e) => {
    if (!drag || drag.id !== e.pointerId) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    drag = null;
    const vertical = !isLandscape();
    const main = vertical ? -dy : -dx; // up or toward the park opens
    if (Math.hypot(dx, dy) < 8) cycle();
    else snapFromDrag(main, vertical);
  });
  handle.addEventListener("pointercancel", () => { drag = null; });

  const syncChrome = (): void => {
    if (!isMobile()) {
      gate.hidden = true;
      hint.hidden = true;
      return;
    }
    const portrait = !isLandscape();
    const fs = isFullscreen();
    const skipped = sessionStorage.getItem("dp-skip-gate") === "1";
    // Portrait on a phone: offer full screen + landscape, unless already in it or skipped.
    gate.hidden = !portrait || fs || skipped;
    // iOS cannot lock orientation or enter element fullscreen; ask the owner to rotate.
    hint.hidden = !(isIOS() && portrait && !fs && !hintGone);
    if (fsBtn) fsBtn.textContent = fs ? "Exit" : "Full screen";
  };

  const dismissGate = (): void => {
    try { sessionStorage.setItem("dp-skip-gate", "1"); } catch { /* */ }
    gate.hidden = true;
    syncChrome();
  };

  playFs.addEventListener("click", async () => {
    await requestFsAndLandscape();
    dismissGate();
  });
  playSkip.addEventListener("click", dismissGate);
  hintDismiss.addEventListener("click", () => { hintGone = true; hint.hidden = true; });

  fsBtn?.addEventListener("click", async () => {
    if (isFullscreen() && document.fullscreenElement) await exitFs();
    else await requestFsAndLandscape();
    syncChrome();
  });

  document.addEventListener("fullscreenchange", () => { syncChrome(); onResize(); });
  window.addEventListener("orientationchange", () => { syncChrome(); onResize(); });
  window.addEventListener("resize", syncChrome);
  window.matchMedia(MQ).addEventListener("change", () => {
    if (!isMobile()) setSheet("collapsed");
    syncChrome();
    onResize();
  });

  // Don't let the page scroll or pinch-zoom behind the canvas.
  const stopPage = (e: TouchEvent): void => {
    const t = e.target as HTMLElement | null;
    if (!t) return;
    if (t.closest("#sheet-body") && sheet !== "collapsed") return; // let the sheet scroll
    if (t.closest("input, textarea, select, button")) return;
    e.preventDefault();
  };
  document.addEventListener("touchmove", stopPage, { passive: false });
  document.addEventListener("gesturestart", (e) => e.preventDefault());

  syncChrome();
  return {
    setSheet,
    sheet: () => sheet,
    enterFullscreen: requestFsAndLandscape,
    exitFullscreen: exitFs,
    dismissGate,
  };
}
