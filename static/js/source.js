/**
 * Client manuscript renderer with UTF-16 offset highlighting, exact-substring
 * fallback, curved SVG margin-note connector threads, and mobile bottom sheet.
 */

import {
  state,
  el,
  icon,
  createStatusBadge,
  getEffectiveStatus,
  isDesktop,
  notify,
} from "./state.js";

const SVG_NS = "http://www.w3.org/2000/svg";
let lastFocusedBeforeSheet = null;
let rafScheduled = false;
let resizeObserver = null;

/**
 * Resolve exact UTF-16 code-unit span for an item in JavaScript.
 * Trusts server UTF-16 offsets when they match the quote verbatim, with a
 * safe exact-substring / normalized-whitespace fallback so highlights never drift
 * after emojis, surrogate pairs, CRLF, or double spaces.
 */
export function resolveSpan(text, item) {
  if (!item || !item.quote || typeof text !== "string") return null;

  const q = item.quote;
  const qLower = q.toLowerCase();

  if (typeof item.start === "number" && typeof item.end === "number") {
    const sliced = text.slice(item.start, item.end);
    if (sliced.toLowerCase() === qLower) {
      return { start: item.start, end: item.end };
    }
    const normSliced = sliced.replace(/[\r\n \t]+/g, " ").trim().toLowerCase();
    const normQ = q.replace(/[\r\n \t]+/g, " ").trim().toLowerCase();
    if (normSliced && normSliced === normQ) {
      return { start: item.start, end: item.end };
    }
  }

  // Fallback 1: exact case-insensitive substring search in original text
  const exactIdx = text.toLowerCase().indexOf(qLower);
  if (exactIdx !== -1) {
    return { start: exactIdx, end: exactIdx + q.length };
  }

  // Fallback 2: whitespace-tolerant search
  const tokens = q.trim().split(/[\r\n \t]+/).map((t) =>
    t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  );
  if (tokens.length > 0) {
    const re = new RegExp(tokens.join("[\\r\\n \\t]+"), "i");
    const m = re.exec(text);
    if (m) {
      return { start: m.index, end: m.index + m[0].length };
    }
  }

  return null;
}

/**
 * Build non-overlapping highlight spans from verified items.
 * Prioritizes the currently active item so its exact quote is always cleanly addressable.
 */
function buildHighlightSpans(text, items, focusItemId = null) {
  const candidates = [];
  for (const item of items) {
    if (!item.quote) continue;
    const eff = getEffectiveStatus(item);
    if (eff === "Missing" && item.status === "Missing") continue;
    const span = resolveSpan(text, item);
    if (!span || span.end <= span.start) continue;
    candidates.push({
      itemId: item.id,
      start: span.start,
      end: span.end,
      status: eff === "Confirmed_by_you" ? "confirmed" : item.status.toLowerCase(),
      isFocused: item.id === focusItemId,
      isUnclear: item.status === "Unclear",
    });
  }

  // Sort: focused item first, then Unclear before Confirmed (vague terms stand out), then earlier & longer
  candidates.sort((a, b) => {
    if (a.isFocused !== b.isFocused) return a.isFocused ? -1 : 1;
    if (a.isUnclear !== b.isUnclear) return a.isUnclear ? -1 : 1;
    if (a.start !== b.start) return a.start - b.start;
    return (b.end - b.start) - (a.end - a.start);
  });

  const accepted = [];
  for (const c of candidates) {
    const overlaps = accepted.some((a) => c.start < a.end && a.start < c.end);
    if (!overlaps) {
      accepted.push(c);
    }
  }

  accepted.sort((a, b) => a.start - b.start);
  return accepted;
}

function buildManuscriptNode(text, items, focusItemId, interactive = true) {
  const p = el("p", { className: "manuscript-text" });
  const spans = buildHighlightSpans(text, items, focusItemId);
  let cursor = 0;

  for (const sp of spans) {
    if (sp.start > cursor) {
      p.appendChild(document.createTextNode(text.slice(cursor, sp.start)));
    }
    const rawSlice = text.slice(sp.start, sp.end);
    // Split multiline highlights across blank lines so empty lines never get a vertical sliver mark.
    const segments = rawSlice.split(/(\r?\n)/);
    let firstMark = true;
    for (const seg of segments) {
      if (seg === "\n" || seg === "\r\n") {
        p.appendChild(document.createTextNode(seg));
        continue;
      }
      if (!seg || !seg.trim()) {
        p.appendChild(document.createTextNode(seg));
        continue;
      }
      const mark = el("mark", {
        className: `qmark qmark--${sp.status}${sp.itemId === focusItemId ? " is-active" : ""}`,
        dataset: { itemId: sp.itemId },
        text: seg,
        tabindex: interactive && firstMark ? "0" : null,
        role: interactive && firstMark ? "button" : null,
        "aria-label": interactive && firstMark ? `View finding for "${rawSlice.replace(/\s+/g, " ").trim()}"` : null,
      });
      firstMark = false;

      if (interactive) {
        mark.addEventListener("mouseenter", () => {
          if (!state.lockedItemId) {
            state.activeItemId = sp.itemId;
            syncActiveHighlights();
            scheduleThreadDraw();
          }
        });
        mark.addEventListener("mouseleave", () => {
          if (!state.lockedItemId) {
            state.activeItemId = null;
            syncActiveHighlights();
            scheduleThreadDraw();
          }
        });
        mark.addEventListener("click", () => {
          state.lockedItemId = sp.itemId;
          state.activeItemId = sp.itemId;
          notify("activeItem");
          if (isDesktop() && state.desktopTab === "review") {
            const row = document.querySelector(`.review-row[data-item-id="${sp.itemId}"]`);
            if (row) row.scrollIntoView({ block: "nearest", behavior: "smooth" });
          }
          scheduleThreadDraw();
        });
      }

      p.appendChild(mark);
    }
    cursor = sp.end;
  }

  if (cursor < text.length) {
    p.appendChild(document.createTextNode(text.slice(cursor)));
  }

  return p;
}

const SAMPLE_REPLY_TEXT =
  "Target audience: Local bakery shoppers in Pune.\n" +
  "Timeline: Launch by March 15, 2027.\n" +
  "Budget: ₹45,000 fixed fee.\n" +
  "Content owner: Maya will deliver photos and copy by March 1, 2027.\n" +
  "Hosting & domain: Deployed on our existing Vercel account with domain crumb.in.\n" +
  "Revisions: 2 revision rounds included.\n" +
  "Definition of done: All pages live on HTTPS and contact form tested.";

export function renderSourcePane(onSubmitReply = null, onClearReply = null) {
  const pane = document.getElementById("source-pane");
  if (!pane || !state.analysis) return;

  pane.textContent = "";
  const mode = state.analysis.verification_stats.mode;
  const focusId = state.activeItemId || state.lockedItemId;
  const hasReply = Boolean(state.replyText && state.replyText.trim());

  const originalItems = state.analysis.items.filter((i) => (i.source || "original") === "original");
  const replyItems = state.analysis.items.filter((i) => i.source === "reply");

  const header = el("div", { className: "source-header" }, [
    el("div", { className: "source-title-wrap" }, [
      el("h2", { className: "pane-title", text: "Client’s message" }),
      el("span", {
        className: "source-mode",
        text: mode === "hybrid_llm" ? "Hybrid AI + guard" : "Rule engine",
      }),
    ]),
  ]);

  if (hasReply) {
    pane.appendChild(header);
    pane.appendChild(el("p", { className: "source-block-label", text: "Original message" }));
    pane.appendChild(
      el("div", { className: "manuscript-sheet" }, [
        buildManuscriptNode(state.sourceText, originalItems, focusId, true),
      ])
    );
    pane.appendChild(el("p", { className: "source-block-label source-block-label--reply", text: "Client reply" }));
    pane.appendChild(
      el("div", { className: "manuscript-sheet manuscript-sheet--reply" }, [
        buildManuscriptNode(state.replyText, replyItems, focusId, true),
      ])
    );
  } else {
    pane.appendChild(header);
    pane.appendChild(
      el("div", { className: "manuscript-sheet" }, [
        buildManuscriptNode(state.sourceText, originalItems, focusId, true),
      ])
    );
  }

  const legend = el("div", { className: "source-legend" }, [
    el("span", { className: "legend-item" }, [
      el("span", { className: "legend-swatch legend-swatch--confirmed", "aria-hidden": "true" }),
      "Confirmed quote",
    ]),
    el("span", { className: "legend-item" }, [
      el("span", { className: "legend-swatch legend-swatch--unclear", "aria-hidden": "true" }),
      "Unclear / vague term",
    ]),
  ]);

  const hint = el("p", {
    className: "source-hint",
    text: "Hover or click any finding to trace its curved thread back to the exact words it came from.",
  });

  pane.appendChild(legend);
  pane.appendChild(hint);

  // Reply Loop inline section
  if (onSubmitReply) {
    const replyBox = el("div", { className: "reply-box" });
    const actionsRow = el("div", { className: "reply-trigger-row" }, [
      el("button", {
        type: "button",
        className: "btn-secondary",
        "aria-expanded": state.replyOpen ? "true" : "false",
        onClick: () => {
          state.replyOpen = !state.replyOpen;
          renderSourcePane(onSubmitReply, onClearReply);
          scheduleThreadDraw();
          if (state.replyOpen) {
            const ta = document.getElementById("reply-input");
            if (ta) ta.focus();
          }
        },
      }, [hasReply ? "Edit client reply" : "Add client reply"]),
      hasReply && onClearReply
        ? el("button", {
            type: "button",
            className: "btn-ghost",
            onClick: () => onClearReply(),
          }, ["Clear reply"])
        : null,
    ]);
    replyBox.appendChild(actionsRow);

    if (state.replyOpen) {
      const ta = el("textarea", {
        id: "reply-input",
        name: "reply-input",
        className: "reply-textarea",
        rows: "5",
        placeholder: "Paste the client’s answer here to re-analyze alongside the original message…",
        "aria-label": "Client reply message",
      });
      ta.value = state.replyText || "";

      const form = el("form", {
        className: "reply-form",
        onSubmit: async (ev) => {
          ev.preventDefault();
          await onSubmitReply(ta.value);
        },
      }, [
        ta,
        el("div", { className: "reply-form-footer" }, [
          el("button", {
            type: "button",
            className: "btn-ghost",
            onClick: () => {
              ta.value = SAMPLE_REPLY_TEXT;
              ta.focus();
            },
          }, ["Fill sample reply"]),
          el("button", { type: "submit", className: "btn-primary reply-submit-btn" }, [
            "Re-analyze with reply",
          ]),
        ]),
      ]);
      replyBox.appendChild(form);
    }

    pane.appendChild(replyBox);
  }

  scheduleThreadDraw();
}

export function syncActiveHighlights() {
  const targetId = state.activeItemId || state.lockedItemId;

  document.querySelectorAll("#source-pane .qmark").forEach((m) => {
    m.classList.toggle("is-active", m.dataset.itemId === targetId);
  });

  document.querySelectorAll("#panel-review .review-row").forEach((r) => {
    r.classList.toggle("is-active", r.dataset.itemId === targetId);
  });
}

/* --------------------------------------------------------------------------
   Curved SVG Thread Overlay (signature desktop interaction)
   -------------------------------------------------------------------------- */

function clearThreads() {
  const svg = document.getElementById("thread-layer");
  if (svg) svg.textContent = "";
}

function drawActiveThread() {
  const svg = document.getElementById("thread-layer");
  if (!svg) return;
  svg.textContent = "";

  if (state.view !== "workspace" || !isDesktop() || state.desktopTab !== "review") {
    return;
  }

  const targetId = state.activeItemId || state.lockedItemId;
  if (!targetId || !state.analysis) return;

  const mark = document.querySelector(`#source-pane .qmark[data-item-id="${targetId}"]`);
  const row = document.querySelector(`#panel-review .review-row[data-item-id="${targetId}"]`);
  if (!mark || !row) return;

  const sourcePane = document.getElementById("source-pane");
  if (!sourcePane) return;

  const markRect = mark.getBoundingClientRect();
  const rowRect = row.getBoundingClientRect();
  const paneRect = sourcePane.getBoundingClientRect();

  // Only draw when both ends are meaningfully visible inside viewport / sticky pane
  if (markRect.width === 0 || rowRect.width === 0) return;
  if (markRect.bottom < paneRect.top || markRect.top > paneRect.bottom) return;
  if (rowRect.bottom < 56 || rowRect.top > window.innerHeight) return;

  const item = state.analysis.items.find((i) => i.id === targetId);
  const eff = item ? getEffectiveStatus(item) : "Unclear";
  const toneSlug =
    eff === "Confirmed_by_you"
      ? "human"
      : eff === "Confirmed"
      ? "confirmed"
      : eff === "Missing"
      ? "missing"
      : "unclear";

  // Use the last line rect of a wrapped inline mark when available
  const rects = mark.getClientRects();
  const endRect = rects.length > 0 ? rects[rects.length - 1] : markRect;

  const x1 = endRect.right + 2;
  const y1 = endRect.top + endRect.height / 2;
  const x2 = rowRect.left - 4;
  const y2 = rowRect.top + Math.min(28, rowRect.height / 2);

  if (x2 <= x1 + 8) return;

  const dx = Math.max(40, (x2 - x1) * 0.48);
  const d = `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${(x1 + dx).toFixed(1)} ${y1.toFixed(1)}, ${(x2 - dx).toFixed(1)} ${y2.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`;

  // Soft halo underneath so highlighted manuscript text stays legible if the curve crosses it.
  const halo = document.createElementNS(SVG_NS, "path");
  halo.setAttribute("d", d);
  halo.setAttribute("class", "thread-halo");
  svg.appendChild(halo);

  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", d);
  path.setAttribute("class", `thread-path thread-path--${toneSlug}`);
  svg.appendChild(path);

  const dotStart = document.createElementNS(SVG_NS, "circle");
  dotStart.setAttribute("cx", x1.toFixed(1));
  dotStart.setAttribute("cy", y1.toFixed(1));
  dotStart.setAttribute("r", "3.5");
  dotStart.setAttribute("class", `thread-dot thread-dot--${toneSlug}`);
  svg.appendChild(dotStart);

  const dotEnd = document.createElementNS(SVG_NS, "circle");
  dotEnd.setAttribute("cx", x2.toFixed(1));
  dotEnd.setAttribute("cy", y2.toFixed(1));
  dotEnd.setAttribute("r", "3.5");
  dotEnd.setAttribute("class", `thread-dot thread-dot--${toneSlug}`);
  svg.appendChild(dotEnd);
}

export function scheduleThreadDraw() {
  if (rafScheduled) return;
  rafScheduled = true;
  window.requestAnimationFrame(() => {
    rafScheduled = false;
    drawActiveThread();
  });
}

export function bindThreadListeners() {
  const redraw = () => scheduleThreadDraw();
  window.addEventListener("scroll", redraw, { passive: true, capture: true });
  window.addEventListener("resize", () => {
    if (!isDesktop()) clearThreads();
    scheduleThreadDraw();
  });

  if (typeof ResizeObserver !== "undefined") {
    resizeObserver = new ResizeObserver(redraw);
    const ws = document.getElementById("workspace-view");
    if (ws) resizeObserver.observe(ws);
  }
}

/* --------------------------------------------------------------------------
   Mobile Source Bottom Sheet (< 1024px)
   -------------------------------------------------------------------------- */

export function openSourceSheet(item, triggerEl = null) {
  const backdrop = document.getElementById("source-sheet-backdrop");
  const sheet = document.getElementById("source-sheet");
  if (!backdrop || !sheet || !state.analysis) return;

  lastFocusedBeforeSheet = triggerEl || document.activeElement;
  sheet.textContent = "";

  const eff = getEffectiveStatus(item);
  const closeBtn = el("button", {
    type: "button",
    className: "nav-btn nav-btn--icon",
    "aria-label": "Close source sheet",
    onClick: closeSourceSheet,
  }, [icon("x", 18)]);

  const head = el("div", { className: "dialog-head" }, [
    el("h2", { className: "dialog-title", id: "source-sheet-title", text: item.label }),
    closeBtn,
  ]);

  const activeText = item.source === "reply" && state.replyText ? state.replyText : state.sourceText;
  const manuscriptWrap = el("div", { className: "sheet-manuscript" }, [
    item.quote
      ? buildManuscriptNode(activeText, [item], item.id, false)
      : el("p", {
          className: "manuscript-text",
          text: "No matching phrase in the client’s message. This item is marked Missing to avoid assumptions.",
        }),
  ]);

  const overrideSelect = el("select", {
    id: `sheet-override-${item.id}`,
    name: `sheet-override-${item.id}`,
    className: "override-select",
    "aria-label": `Override status for ${item.label}`,
    onChange: (ev) => {
      const val = ev.target.value;
      if (val === "reset") {
        delete state.overrides[item.id];
      } else {
        state.overrides[item.id] = val;
      }
      notify("items");
      openSourceSheet(item, lastFocusedBeforeSheet);
    },
  }, [
    el("option", { value: "reset", text: "Override…" }),
    el("option", { value: "Confirmed_by_you", text: "Confirmed by you" }),
    el("option", { value: "Unclear", text: "Unclear" }),
    el("option", { value: "Missing", text: "Missing" }),
  ]);
  overrideSelect.value = state.overrides[item.id] || "reset";

  const meta = el("div", { className: "sheet-item-meta" }, [
    el("div", { className: "sheet-item-meta-row" }, [
      createStatusBadge(eff),
      overrideSelect,
    ]),
    item.reason ? el("p", { className: "sheet-reason", text: item.reason }) : null,
  ]);

  sheet.appendChild(el("div", { className: "sheet-handle", "aria-hidden": "true" }));
  sheet.appendChild(head);
  sheet.appendChild(manuscriptWrap);
  sheet.appendChild(meta);

  backdrop.classList.remove("hidden");
  closeBtn.focus();

  // Scroll the highlighted mark inside the bottom sheet into view
  window.requestAnimationFrame(() => {
    const activeMark = sheet.querySelector(".qmark.is-active");
    if (activeMark) {
      activeMark.scrollIntoView({ block: "center", behavior: "smooth" });
    }
  });
}

export function closeSourceSheet() {
  const backdrop = document.getElementById("source-sheet-backdrop");
  if (!backdrop || backdrop.classList.contains("hidden")) return;
  backdrop.classList.add("hidden");
  if (lastFocusedBeforeSheet && typeof lastFocusedBeforeSheet.focus === "function") {
    lastFocusedBeforeSheet.focus();
  }
  lastFocusedBeforeSheet = null;
}

export function isSourceSheetOpen() {
  const backdrop = document.getElementById("source-sheet-backdrop");
  return Boolean(backdrop && !backdrop.classList.contains("hidden"));
}
