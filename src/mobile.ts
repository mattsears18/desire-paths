/** Phone layout: bottom sheet in portrait, slim drawer in landscape, fullscreen play. */

export type Sheet = "collapsed" | "half" | "full";
export type IOSBrowser = "safari" | "chrome" | "firefox" | "edge" | "other";

const MQ = "(max-width: 767px), (max-height: 540px) and (max-width: 1024px)";
const VIEWPORT = "width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover";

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

export function isIPhone(): boolean {
  return /iP(hone|od)/.test(navigator.userAgent);
}

export function iosBrowser(): IOSBrowser | null {
  if (!isIOS()) return null;
  const ua = navigator.userAgent;
  if (/CriOS/.test(ua) || /GSA\//.test(ua)) return "chrome";
  if (/FxiOS/.test(ua)) return "firefox";
  if (/EdgiOS/.test(ua)) return "edge";
  return "safari";
}

export function isStandalone(): boolean {
  const nav = window.navigator as Navigator & { standalone?: boolean };
  if (nav.standalone === true) return true;
  if (window.matchMedia("(display-mode: standalone)").matches) return true;
  if (window.matchMedia("(display-mode: fullscreen)").matches) return true;
  return false;
}

export function canElementFullscreen(): boolean {
  // iPhone WebKit (Safari, Chrome, Firefox, Edge) does not support element fullscreen.
  if (isIPhone()) return false;
  const doc = document as Document & { webkitFullscreenEnabled?: boolean };
  if (document.fullscreenEnabled) return true;
  if (doc.webkitFullscreenEnabled) return true;
  const el = document.documentElement as HTMLElement & {
    webkitRequestFullscreen?: () => void;
    webkitRequestFullScreen?: () => void;
  };
  return typeof el.webkitRequestFullscreen === "function" || typeof el.webkitRequestFullScreen === "function";
}

export function isFullscreen(): boolean {
  const doc = document as Document & { webkitFullscreenElement?: Element | null };
  return Boolean(document.fullscreenElement || doc.webkitFullscreenElement);
}

export function installCopy(browser: IOSBrowser | null = iosBrowser()): string {
  switch (browser) {
    case "chrome":
      return "iPhone Chrome can't go full screen. Tap the Share icon in the address bar, then Add to Home Screen. On iOS 16.4 or later, open Desire Paths from your home screen for a full-screen landscape web app.";
    case "firefox":
      return "iPhone Firefox can't go full screen. Tap Share → Add to Home Screen, then open Desire Paths from your home screen for full-screen landscape.";
    case "edge":
      return "iPhone Edge can't go full screen. Tap Share → Add to Home Screen, then open Desire Paths from your home screen for full-screen landscape.";
    case "safari":
      return "iPhone Safari can't go full screen. Tap Share → Add to Home Screen, then open Desire Paths from your home screen for full-screen landscape.";
    default:
      return "This browser on iPhone can't go full screen. Add Desire Paths to your Home Screen, then open it from there for full-screen landscape.";
  }
}

async function requestFsAndLandscape(): Promise<void> {
  try {
    const root = document.documentElement as HTMLElement & {
      requestFullscreen?: () => Promise<void>;
      webkitRequestFullscreen?: () => void;
      webkitRequestFullScreen?: () => void;
    };
    if (!isFullscreen()) {
      if (typeof root.requestFullscreen === "function") await root.requestFullscreen();
      else if (typeof root.webkitRequestFullscreen === "function") root.webkitRequestFullscreen();
      else if (typeof root.webkitRequestFullScreen === "function") root.webkitRequestFullScreen();
    }
  } catch {
    /* iOS: element fullscreen is not available */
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
    const doc = document as Document & { webkitExitFullscreen?: () => void };
    if (document.fullscreenElement && document.exitFullscreen) await document.exitFullscreen();
    else if (doc.webkitExitFullscreen) doc.webkitExitFullscreen();
  } catch {
    /* already exited */
  }
}

function resetViewportZoom(): void {
  const meta = document.querySelector('meta[name="viewport"]');
  if (meta) {
    meta.setAttribute("content", "width=device-width, initial-scale=1, maximum-scale=1, user-scalable=yes, viewport-fit=cover");
    requestAnimationFrame(() => {
      meta.setAttribute("content", VIEWPORT);
      window.scrollTo(0, 0);
    });
  }
  window.scrollTo(0, 0);
}

export interface MobileApi {
  setSheet: (s: Sheet) => void;
  sheet: () => Sheet;
  enterFullscreen: () => Promise<void>;
  exitFullscreen: () => Promise<void>;
  dismissGate: () => void;
  canFullscreen: () => boolean;
  isStandalone: () => boolean;
  iosBrowser: () => IOSBrowser | null;
  showFsHelp: () => void;
  dismissFsHelp: () => void;
  resetZoom: () => void;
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
  const fsHelp = document.getElementById("fs-help")!;
  const fsHelpCopy = document.getElementById("fs-help-copy")!;
  const fsHelpDismiss = document.getElementById("fs-help-dismiss") as HTMLButtonElement;
  const gateCopy = document.getElementById("gate-copy")!;
  const resetBtn = document.getElementById("reset-zoom") as HTMLButtonElement | null;
  const gateIllo = gate.querySelector(".share-illo") as HTMLElement | null;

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

  const showFsHelp = (): void => {
    fsHelpCopy.textContent = installCopy();
    fsHelp.hidden = false;
  };

  const dismissFsHelp = (): void => {
    fsHelp.hidden = true;
  };

  const syncViewportSize = (): void => {
    const vv = window.visualViewport;
    const h = vv ? Math.round(vv.height) : window.innerHeight;
    document.documentElement.style.setProperty("--app-h", `${h}px`);
    const scaled = Boolean(vv && Math.abs(vv.scale - 1) > 0.02);
    if (resetBtn) resetBtn.hidden = !scaled;
  };

  const syncChrome = (): void => {
    syncViewportSize();
    if (!isMobile()) {
      gate.hidden = true;
      hint.hidden = true;
      fsHelp.hidden = true;
      return;
    }
    const portrait = !isLandscape();
    const fs = isFullscreen();
    const standalone = isStandalone();
    const skipped = sessionStorage.getItem("dp-skip-gate") === "1";
    // Portrait on a phone: offer full screen + landscape, unless already in it, standalone, or skipped.
    gate.hidden = !portrait || fs || standalone || skipped;
    // iOS cannot lock orientation or enter element fullscreen; ask the owner to rotate.
    // Don't stack the hint on top of the play gate.
    hint.hidden = !(isIOS() && portrait && !fs && !standalone && !hintGone && gate.hidden && fsHelp.hidden);
    if (fsBtn) {
      fsBtn.hidden = standalone;
      fsBtn.textContent = fs ? "Exit" : "Full screen";
    }
  };

  const dismissGate = (): void => {
    try { sessionStorage.setItem("dp-skip-gate", "1"); } catch { /* */ }
    gate.hidden = true;
    syncChrome();
  };

  const applyIosGateCopy = (): void => {
    if (!isIPhone() && !(isIOS() && !canElementFullscreen())) return;
    gateCopy.textContent = installCopy();
    playFs.textContent = "Got it";
    playSkip.hidden = true;
    if (gateIllo) gateIllo.hidden = false;
  };

  playFs.addEventListener("click", async () => {
    if (canElementFullscreen()) await requestFsAndLandscape();
    dismissGate();
  });
  playSkip.addEventListener("click", dismissGate);
  hintDismiss.addEventListener("click", () => { hintGone = true; hint.hidden = true; });

  fsBtn?.addEventListener("click", async () => {
    if (isStandalone()) return;
    if (isFullscreen()) await exitFs();
    else if (!canElementFullscreen()) showFsHelp();
    else await requestFsAndLandscape();
    syncChrome();
  });
  fsHelpDismiss.addEventListener("click", dismissFsHelp);
  fsHelp.addEventListener("click", (e) => {
    if (e.target === fsHelp) dismissFsHelp();
  });
  resetBtn?.addEventListener("click", () => {
    resetViewportZoom();
    syncViewportSize();
  });

  document.addEventListener("fullscreenchange", () => { syncChrome(); onResize(); });
  document.addEventListener("webkitfullscreenchange", () => { syncChrome(); onResize(); });
  window.addEventListener("orientationchange", () => { syncChrome(); onResize(); });
  window.addEventListener("resize", () => { syncChrome(); onResize(); });
  window.visualViewport?.addEventListener("resize", () => { syncViewportSize(); onResize(); });
  window.visualViewport?.addEventListener("scroll", syncViewportSize);
  window.matchMedia(MQ).addEventListener("change", () => {
    if (!isMobile()) setSheet("collapsed");
    syncChrome();
    onResize();
  });

  // Don't let the page scroll or pinch-zoom behind the canvas.
  const stopPage = (e: TouchEvent): void => {
    if (e.touches.length > 1) {
      e.preventDefault();
      return;
    }
    const t = e.target as HTMLElement | null;
    if (!t) return;
    if (t.closest("#sheet-body") && sheet !== "collapsed") return; // let the sheet scroll
    if (t.closest("input, textarea, select")) return;
    e.preventDefault();
  };
  document.addEventListener("touchmove", stopPage, { passive: false });

  const blockGesture = (e: Event): void => { e.preventDefault(); };
  document.addEventListener("gesturestart", blockGesture, { passive: false });
  document.addEventListener("gesturechange", blockGesture, { passive: false });
  document.addEventListener("gestureend", blockGesture, { passive: false });
  document.addEventListener("dblclick", (e) => e.preventDefault(), { capture: true });

  // Block iOS Chrome/Safari double-tap page zoom, including on buttons.
  let lastTapAt = 0;
  document.addEventListener("touchend", (e) => {
    const now = Date.now();
    const t = e.target as HTMLElement | null;
    const onUi = !t || !t.closest("#view");
    if (onUi && now - lastTapAt < 350) e.preventDefault();
    lastTapAt = now;
  }, { passive: false, capture: true });

  applyIosGateCopy();
  syncChrome();
  return {
    setSheet,
    sheet: () => sheet,
    enterFullscreen: requestFsAndLandscape,
    exitFullscreen: exitFs,
    dismissGate,
    canFullscreen: canElementFullscreen,
    isStandalone,
    iosBrowser,
    showFsHelp,
    dismissFsHelp,
    resetZoom: () => { resetViewportZoom(); syncViewportSize(); },
  };
}
