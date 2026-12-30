/**
 * Lightweight vanilla JS 1/5 spotlight feature walkthrough tour (no external library).
 * Stores completion/skip state in localStorage so it auto-runs once for first-time visitors.
 */

import { el } from "./state.js";

const TOUR_STORAGE_KEY = "briefready_tour_done";

const TOUR_STEPS = [
  {
    target: () => {
      const sidebar = document.getElementById("project-sidebar");
      const toggle = document.getElementById("btn-sidebar-toggle");
      if (sidebar && window.getComputedStyle(sidebar).display !== "none" && sidebar.getBoundingClientRect().width > 40) {
        return sidebar;
      }
      return toggle;
    },
    title: "Project History Sidebar",
    description:
      "Start a fresh brief anytime, revisit analyzed projects, and click the pencil icon to give any project a custom name. Guests get tab-local history; signed-in users save permanently.",
    preferredPlacement: "right",
  },
  {
    target: () => document.getElementById("source-input"),
    title: "Paste What Your Client Sent",
    description:
      "Drop a messy WhatsApp note, Slack thread, or multi-paragraph email here. BriefReady never invents facts — every finding links back to an exact substring.",
    preferredPlacement: "bottom",
  },
  {
    target: () => document.getElementById("btn-analyze"),
    title: "Analyze & Verify Quotes",
    description:
      "Scans vague terms, extracts structured facts, runs our quote-verification guard with exact UTF-16 highlighting, and builds your readiness score.",
    preferredPlacement: "top",
  },
  {
    target: () => document.getElementById("samples-grid"),
    title: "Try Sample Client Briefs",
    description:
      "Test BriefReady in one click with a vague bakery WhatsApp, a mid-scope e-commerce email, or a complete app brief that hits Ready to Scope.",
    preferredPlacement: "top",
  },
  {
    target: () => document.getElementById("btn-export"),
    title: "Export & Share Actions",
    description:
      "Once analyzed, copy your brief, checklist, or client questions in one click, download Markdown (.md), print/save a clean PDF, or save a draft.",
    preferredPlacement: "bottom",
  },
];

let currentStep = 0;
let active = false;
let onPrepareCallback = null;
let overlayEl = null;
let spotlightEl = null;
let cardEl = null;

export function hasCompletedTour() {
  try {
    return localStorage.getItem(TOUR_STORAGE_KEY) === "1";
  } catch {
    return true;
  }
}

export function markTourCompleted() {
  try {
    localStorage.setItem(TOUR_STORAGE_KEY, "1");
  } catch {
    // ignore storage errors
  }
}

function ensureDom() {
  if (overlayEl) return;
  overlayEl = el("div", { className: "tour-overlay hidden", id: "tour-overlay", "aria-hidden": "true" });
  spotlightEl = el("div", { className: "tour-spotlight hidden", id: "tour-spotlight", "aria-hidden": "true" });
  cardEl = el("div", {
    className: "tour-card hidden",
    id: "tour-card",
    role: "dialog",
    "aria-modal": "true",
    "aria-labelledby": "tour-step-title",
  });
  document.body.appendChild(overlayEl);
  document.body.appendChild(spotlightEl);
  document.body.appendChild(cardEl);

  window.addEventListener("resize", () => {
    if (active) positionCurrentStep();
  });
  window.addEventListener(
    "scroll",
    () => {
      if (active) positionCurrentStep();
    },
    { passive: true, capture: true }
  );
  document.addEventListener("keydown", (ev) => {
    if (active && ev.key === "Escape") {
      ev.preventDefault();
      endTour();
    }
  });
}

function positionCurrentStep() {
  const step = TOUR_STEPS[currentStep];
  if (!step || !cardEl || !spotlightEl) return;
  const target = step.target();
  if (!target) {
    endTour();
    return;
  }

  const rect = target.getBoundingClientRect();
  const pad = 6;
  const top = Math.max(4, rect.top - pad);
  const left = Math.max(4, rect.left - pad);
  const width = Math.min(window.innerWidth - left - 4, rect.width + pad * 2);
  const height = Math.min(window.innerHeight - top - 4, rect.height + pad * 2);

  spotlightEl.style.top = `${top}px`;
  spotlightEl.style.left = `${left}px`;
  spotlightEl.style.width = `${Math.max(36, width)}px`;
  spotlightEl.style.height = `${Math.max(32, height)}px`;

  // Measure card and position smartly within viewport bounds
  const cardW = Math.min(320, window.innerWidth - 24);
  cardEl.style.width = `${cardW}px`;
  const cardH = cardEl.offsetHeight || 180;
  const gap = 14;
  let cardTop = rect.bottom + gap;
  let cardLeft = rect.left;

  if (step.preferredPlacement === "right" && rect.right + cardW + gap < window.innerWidth - 12) {
    cardLeft = rect.right + gap;
    cardTop = Math.max(16, rect.top + 24);
  } else if (step.preferredPlacement === "top" && rect.top - cardH - gap > 16) {
    cardTop = rect.top - cardH - gap;
    cardLeft = rect.left + rect.width / 2 - cardW / 2;
  } else if (step.preferredPlacement === "bottom" && rect.bottom + cardH + gap < window.innerHeight - 12) {
    cardTop = rect.bottom + gap;
    cardLeft = rect.left + rect.width / 2 - cardW / 2;
  } else if (rect.bottom + cardH + gap < window.innerHeight - 12) {
    cardTop = rect.bottom + gap;
  } else {
    cardTop = Math.max(16, rect.top - cardH - gap);
  }

  // Clamp strictly inside viewport
  cardLeft = Math.max(12, Math.min(cardLeft, window.innerWidth - cardW - 12));
  cardTop = Math.max(12, Math.min(cardTop, window.innerHeight - cardH - 12));

  cardEl.style.left = `${cardLeft}px`;
  cardEl.style.top = `${cardTop}px`;
}

function renderStep() {
  const step = TOUR_STEPS[currentStep];
  if (!step) {
    endTour();
    return;
  }

  const target = step.target();
  if (target && typeof target.scrollIntoView === "function") {
    target.scrollIntoView({ block: "nearest", behavior: "instant" });
  }

  const isLast = currentStep === TOUR_STEPS.length - 1;

  cardEl.textContent = "";
  cardEl.appendChild(
    el("div", { className: "tour-head" }, [
      el("span", {
        className: "tour-counter tabular",
        text: `${currentStep + 1} / ${TOUR_STEPS.length}`,
      }),
      el(
        "button",
        {
          type: "button",
          className: "btn-ghost tour-skip",
          onClick: endTour,
        },
        ["Skip"]
      ),
    ])
  );
  cardEl.appendChild(el("h3", { className: "tour-title", id: "tour-step-title", text: step.title }));
  cardEl.appendChild(el("p", { className: "tour-desc", text: step.description }));

  const nextBtn = el(
    "button",
    {
      type: "button",
      className: "btn-primary tour-next",
      onClick: () => {
        if (isLast) {
          endTour();
        } else {
          currentStep += 1;
          renderStep();
        }
      },
    },
    [isLast ? "Done" : "Next →"]
  );

  cardEl.appendChild(el("div", { className: "tour-footer" }, [nextBtn]));

  window.requestAnimationFrame(() => {
    positionCurrentStep();
    nextBtn.focus();
  });
}

export function startTour(onPrepare = null) {
  ensureDom();
  onPrepareCallback = onPrepare;
  if (typeof onPrepareCallback === "function") {
    onPrepareCallback();
  }
  currentStep = 0;
  active = true;
  overlayEl.classList.remove("hidden");
  spotlightEl.classList.remove("hidden");
  cardEl.classList.remove("hidden");
  renderStep();
}

export function endTour() {
  active = false;
  markTourCompleted();
  if (overlayEl) overlayEl.classList.add("hidden");
  if (spotlightEl) spotlightEl.classList.add("hidden");
  if (cardEl) cardEl.classList.add("hidden");
}

export function isTourActive() {
  return active;
}
