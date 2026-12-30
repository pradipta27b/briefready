/**
 * BriefReady landing page preloader: stroke-draw SVG text + 0→100 counter + slide-up exit.
 * Runs once per browser session via sessionStorage so repeat visits skip directly.
 */

(function () {
  const SESSION_KEY = "briefready_preloader_seen";
  const preloader = document.getElementById("preloader");
  const counter = document.getElementById("preloader-count");
  const bar = document.getElementById("preloader-bar");

  if (!preloader) return;

  const alreadySeen = (() => {
    try {
      return sessionStorage.getItem(SESSION_KEY) === "1";
    } catch {
      return false;
    }
  })();

  const reducedMotion =
    window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  if (alreadySeen || reducedMotion) {
    preloader.classList.add("is-skipped");
    try {
      sessionStorage.setItem(SESSION_KEY, "1");
    } catch {
      // ignore storage errors
    }
    return;
  }

  preloader.classList.add("is-animating");

  const duration = 1250;
  const startTime = performance.now();

  function tick(now) {
    const t = Math.min(1, (now - startTime) / duration);
    const eased = 1 - Math.pow(1 - t, 2.6);
    const pct = Math.round(eased * 100);

    if (counter) counter.textContent = String(pct);
    if (bar) bar.style.transform = `scaleX(${eased.toFixed(4)})`;

    if (t >= 0.62 && !preloader.classList.contains("is-filled")) {
      preloader.classList.add("is-filled");
    }

    if (t < 1) {
      window.requestAnimationFrame(tick);
      return;
    }

    try {
      sessionStorage.setItem(SESSION_KEY, "1");
    } catch {
      // ignore storage errors
    }

    window.setTimeout(() => {
      preloader.classList.add("is-exiting");
      window.setTimeout(() => {
        preloader.classList.add("is-skipped");
      }, 650);
    }, 140);
  }

  window.requestAnimationFrame(tick);
})();
