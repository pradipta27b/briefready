/**
 * Review panel (grouped by 6 categories, status filter, human overrides)
 * and clickable readiness score breakdown.
 */

import {
  state,
  CATEGORIES,
  FIELD_LABELS,
  el,
  icon,
  createStatusBadge,
  getEffectiveStatus,
  isDesktop,
  notify,
  showToast,
} from "./state.js";
import { openSourceSheet, scheduleThreadDraw, syncActiveHighlights } from "./source.js";

function scoreTone(score) {
  if (score < 40) return "missing";
  if (score < 75) return "unclear";
  return "confirmed";
}

export function renderScoreHeader() {
  const host = document.getElementById("score-header");
  if (!host || !state.analysis) return;
  host.textContent = "";

  const stats = state.analysis.verification_stats;
  const tone = scoreTone(stats.readiness_score);

  const scoreNumberEl = el("span", {
    className: `score-number score-number--${tone} tabular`,
    text: String(stats.readiness_score),
  });

  const deltaPill =
    typeof stats.previous_score === "number"
      ? el("span", {
          className: `score-delta tabular${stats.score_delta >= 0 ? " score-delta--up" : " score-delta--down"}`,
          text: `${stats.previous_score} → ${stats.readiness_score} (${stats.score_delta >= 0 ? "+" : ""}${stats.score_delta})`,
        })
      : null;

  const scoreTrigger = el("button", {
    type: "button",
    className: "score-trigger",
    "aria-expanded": state.scoreBreakdownOpen ? "true" : "false",
    "aria-controls": "score-breakdown",
    onClick: () => {
      state.scoreBreakdownOpen = !state.scoreBreakdownOpen;
      renderScoreHeader();
      scheduleThreadDraw();
    },
  }, [
    scoreNumberEl,
    el("span", { className: "score-label", text: stats.readiness_label }),
    deltaPill,
  ]);

  // Animate score number smoothly when a reply updates it (respects prefers-reduced-motion)
  if (typeof state.animateScoreFrom === "number") {
    const startVal = state.animateScoreFrom;
    const endVal = stats.readiness_score;
    state.animateScoreFrom = null;
    const reduced =
      window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!reduced && startVal !== endVal) {
      const startTime = performance.now();
      const duration = 240;
      const tick = (now) => {
        const t = Math.min(1, (now - startTime) / duration);
        const eased = 1 - Math.pow(1 - t, 3);
        scoreNumberEl.textContent = String(Math.round(startVal + (endVal - startVal) * eased));
        if (t < 1) window.requestAnimationFrame(tick);
      };
      window.requestAnimationFrame(tick);
    }
  }

  const explainBtn = el("button", {
    type: "button",
    className: "btn-ghost score-explain-hint",
    onClick: () => {
      state.scoreBreakdownOpen = !state.scoreBreakdownOpen;
      renderScoreHeader();
      scheduleThreadDraw();
    },
  }, [
    icon("help", 14),
    state.scoreBreakdownOpen ? "Hide scoring" : "How it’s scored",
  ]);

  const row = el("div", { className: "score-row" }, [scoreTrigger, explainBtn]);

  const counts = el("p", { className: "score-counts tabular" }, [
    el("span", { className: "score-count-item" }, [
      el("span", { className: "score-count-dot score-count-dot--confirmed", "aria-hidden": "true" }),
      `${stats.confirmed} confirmed`,
    ]),
    el("span", { className: "score-count-item" }, [
      el("span", { className: "score-count-dot score-count-dot--unclear", "aria-hidden": "true" }),
      `${stats.unclear} unclear`,
    ]),
    el("span", { className: "score-count-item" }, [
      el("span", { className: "score-count-dot score-count-dot--missing", "aria-hidden": "true" }),
      `${stats.missing} missing`,
    ]),
    el("span", { className: "muted-note", text: "(10 brief fields)" }),
  ]);

  host.appendChild(row);
  host.appendChild(counts);

  if (stats.downgraded_by_guard > 0) {
    host.appendChild(
      el("p", {
        className: "score-guard-note",
        text: `Guard downgraded ${stats.downgraded_by_guard} item${stats.downgraded_by_guard === 1 ? "" : "s"} to avoid assumptions.`,
      })
    );
  }

  if (state.scoreBreakdownOpen) {
    host.appendChild(buildScoreBreakdown(stats));
  }
}

function buildScoreBreakdown(stats) {
  const cappedText = stats.score_capped
    ? ` Capped at 74 because ${stats.unconfirmed_critical_fields.map((f) => FIELD_LABELS[f]).join(", ")} ${stats.unconfirmed_critical_fields.length === 1 ? "is" : "are"} not Confirmed.`
    : "";

  const grid = el("div", { className: "breakdown-grid" });
  for (const row of stats.score_breakdown || []) {
    const toneClass =
      row.status === "Confirmed"
        ? "breakdown-pts--confirmed"
        : row.status === "Unclear"
        ? "breakdown-pts--unclear"
        : "breakdown-pts--missing";
    grid.appendChild(
      el("div", { className: "breakdown-row" }, [
        el("span", { className: "breakdown-field" }, [
          row.label,
          row.critical ? el("span", { className: "breakdown-critical", text: " (critical)" }) : null,
        ]),
        el("span", {
          className: `breakdown-pts ${toneClass} tabular`,
          text: `${row.points}/10`,
        }),
      ])
    );
  }

  return el("div", { className: "score-breakdown", id: "score-breakdown" }, [
    el("div", { className: "score-breakdown-head" }, [
      el("h3", { className: "score-breakdown-title", text: "Readiness score breakdown" }),
      el("span", { className: "muted-note tabular", text: `${stats.readiness_score} / 100` }),
    ]),
    el("p", { className: "score-formula" }, [
      "Over the 10 brief fields: Confirmed = 10, Unclear = 5, Missing = 0. Below 40: Not Ready to Start. ",
      el("span", { className: "nowrap", text: "40–74" }),
      ": Needs Clarification. 75+: Ready to Scope.",
      cappedText,
    ]),
    grid,
  ]);
}

export function renderReviewPanel() {
  const panel = document.getElementById("panel-review");
  if (!panel || !state.analysis) return;
  panel.textContent = "";

  const items = state.analysis.items;

  // Status filter controls
  const filters = [
    { key: "all", label: "All", count: items.length },
    {
      key: "Confirmed",
      label: "Confirmed",
      count: items.filter((i) => {
        const s = getEffectiveStatus(i);
        return s === "Confirmed" || s === "Confirmed_by_you";
      }).length,
    },
    { key: "Unclear", label: "Unclear", count: items.filter((i) => getEffectiveStatus(i) === "Unclear").length },
    { key: "Missing", label: "Missing", count: items.filter((i) => getEffectiveStatus(i) === "Missing").length },
  ];

  const filterGroup = el("div", { className: "filter-group", role: "group", "aria-label": "Filter items by status" });
  for (const f of filters) {
    filterGroup.appendChild(
      el("button", {
        type: "button",
        className: `filter-btn tabular${state.filter === f.key ? " is-active" : ""}`,
        "aria-pressed": state.filter === f.key ? "true" : "false",
        onClick: () => {
          state.filter = f.key;
          renderReviewPanel();
          scheduleThreadDraw();
        },
      }, [`${f.label} (${f.count})`])
    );
  }

  panel.appendChild(el("div", { className: "filter-bar" }, [filterGroup]));

  const filtered = items.filter((item) => {
    if (state.filter === "all") return true;
    const eff = getEffectiveStatus(item);
    if (state.filter === "Confirmed") return eff === "Confirmed" || eff === "Confirmed_by_you";
    return eff === state.filter;
  });

  if (filtered.length === 0) {
    panel.appendChild(
      el("div", { className: "empty-state", text: `No items match "${state.filter}".` })
    );
    return;
  }

  const targetId = state.activeItemId || state.lockedItemId;

  for (const cat of CATEGORIES) {
    const groupItems = filtered.filter((i) => i.category === cat.key);
    if (groupItems.length === 0) continue;

    const section = el("section", { className: "category-group" });
    section.appendChild(
      el("h3", { className: "category-heading" }, [
        el("span", { text: cat.label }),
        el("span", { className: "tabular", text: String(groupItems.length) }),
      ])
    );

    const list = el("ul", { className: "review-list" });
    for (const item of groupItems) {
      const eff = getEffectiveStatus(item);
      const statusSlug =
        eff === "Confirmed_by_you" ? "human" : eff.toLowerCase();

      const row = el("li", {
        className: `review-row review-row--${statusSlug}${item.id === targetId ? " is-active" : ""}`,
        dataset: { itemId: item.id },
        tabindex: "0",
      });

      const fieldLabel = item.field ? FIELD_LABELS[item.field] || item.field : null;
      const showFieldTag = fieldLabel && fieldLabel.toLowerCase() !== item.label.toLowerCase();
      const showSourceTag = Boolean(state.replyText && item.quote);
      const titleLine = el("div", { className: "review-title-line" }, [
        el("span", { className: "review-item-label", text: item.label }),
        showFieldTag ? el("span", { className: "review-field-tag", text: fieldLabel }) : null,
        showSourceTag
          ? el("span", {
              className: `source-tag source-tag--${item.source === "reply" ? "reply" : "original"}`,
              text: item.source === "reply" ? "Reply" : "Original",
            })
          : null,
      ]);

      const main = el("div", { className: "review-main" }, [titleLine]);
      if (item.quote) {
        main.appendChild(el("p", { className: "review-quote", text: `“${item.quote}”` }));
      }
      if (item.reason) {
        main.appendChild(el("p", { className: "review-reason", text: item.reason }));
      }
      main.appendChild(
        el("span", {
          className: "review-mobile-cue",
          text: item.quote ? "Tap to view in source" : "Tap for details",
        })
      );

      const overrideSelect = el("select", {
        id: `override-${item.id}`,
        name: `override-${item.id}`,
        className: "override-select",
        "aria-label": `Override status for ${item.label}`,
        onClick: (ev) => ev.stopPropagation(),
        onChange: (ev) => {
          ev.stopPropagation();
          const val = ev.target.value;
          if (val === "reset") {
            delete state.overrides[item.id];
            showToast(`Reset “${item.label}” to source status`);
          } else {
            state.overrides[item.id] = val;
            showToast(
              val === "Confirmed_by_you"
                ? `Marked “${item.label}” as Confirmed by you`
                : `Marked “${item.label}” as ${val}`
            );
          }
          notify("items");
        },
      }, [
        el("option", { value: "reset", text: "Override…" }),
        el("option", { value: "Confirmed_by_you", text: "Confirmed by you" }),
        el("option", { value: "Unclear", text: "Unclear" }),
        el("option", { value: "Missing", text: "Missing" }),
      ]);
      overrideSelect.value = state.overrides[item.id] || "reset";

      const side = el("div", { className: "review-side" }, [
        createStatusBadge(eff),
        overrideSelect,
      ]);

      row.appendChild(main);
      row.appendChild(side);

      // Hover / focus / click wire up the curved SVG thread on desktop
      row.addEventListener("mouseenter", () => {
        if (isDesktop()) {
          state.activeItemId = item.id;
          syncActiveHighlights();
          scheduleThreadDraw();
        }
      });
      row.addEventListener("mouseleave", () => {
        if (isDesktop()) {
          state.activeItemId = state.lockedItemId;
          syncActiveHighlights();
          scheduleThreadDraw();
        }
      });
      row.addEventListener("focus", () => {
        if (isDesktop()) {
          state.activeItemId = item.id;
          syncActiveHighlights();
          scheduleThreadDraw();
        }
      });
      row.addEventListener("click", () => {
        if (!isDesktop()) {
          openSourceSheet(item, row);
          return;
        }
        state.lockedItemId = state.lockedItemId === item.id ? null : item.id;
        state.activeItemId = state.lockedItemId || item.id;
        syncActiveHighlights();
        if (item.quote) {
          const mark = document.querySelector(`#source-pane .qmark[data-item-id="${item.id}"]`);
          if (mark) mark.scrollIntoView({ block: "nearest", behavior: "smooth" });
        }
        scheduleThreadDraw();
      });
      row.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" || ev.key === " ") {
          if (ev.target.tagName === "SELECT") return;
          ev.preventDefault();
          row.click();
        }
      });

      list.appendChild(row);
    }

    section.appendChild(list);
    panel.appendChild(section);
  }
}
