/**
 * BriefReady main entry point (Phase B: paste, analyze, review, brief).
 */

import {
  state,
  subscribe,
  loadInitialTheme,
  toggleTheme,
  apiGet,
  apiPost,
  el,
  icon,
  isDesktop,
  showToast,
} from "./state.js";
import {
  renderSourcePane,
  syncActiveHighlights,
  bindThreadListeners,
  scheduleThreadDraw,
  closeSourceSheet,
  isSourceSheetOpen,
} from "./source.js";
import { renderScoreHeader, renderReviewPanel } from "./review.js";
import { renderBriefPanel, renderChecklistPanel } from "./brief.js";
import { renderQuestionsPanel } from "./questions.js";
import {
  loadCustomVagueWords,
  toggleExportMenu,
  closeExportMenu,
  openDraftsDrawer,
  openDictionaryDrawer,
  closeDrawers,
  isAnyDrawerOpen,
} from "./export.js";

let lastFocusedBeforeModal = null;

function setView(view) {
  state.view = view;
  const pasteView = document.getElementById("paste-view");
  const wsView = document.getElementById("workspace-view");
  const editSourceBtn = document.getElementById("btn-edit-source");
  const exportWrap = document.getElementById("export-wrap");

  pasteView.classList.toggle("hidden", view !== "paste");
  wsView.classList.toggle("hidden", view !== "workspace");
  editSourceBtn.classList.toggle("hidden", view !== "workspace");
  if (exportWrap) exportWrap.classList.toggle("hidden", view !== "workspace");
  closeExportMenu();

  if (view === "workspace") {
    renderWorkspace();
  } else {
    state.activeItemId = null;
    state.lockedItemId = null;
    scheduleThreadDraw();
  }
}

function updateCharCount() {
  const input = document.getElementById("source-input");
  const counter = document.getElementById("char-count");
  const clearBtn = document.getElementById("btn-clear-input");
  if (!input || !counter) return;

  const len = input.value.length;
  const max = state.config.max_text_length || 20000;
  counter.textContent = `${len.toLocaleString()} / ${max.toLocaleString()}`;
  counter.classList.toggle("is-over", len > max);
  if (clearBtn) clearBtn.classList.toggle("hidden", len === 0);
}

function showPasteError(message) {
  const box = document.getElementById("paste-error");
  if (!box) return;
  box.textContent = "";
  if (!message) {
    box.classList.add("hidden");
    return;
  }
  box.appendChild(icon("alert", 16));
  box.appendChild(el("span", { text: message }));
  box.classList.remove("hidden");
}

function setLoadingStep(step) {
  const strip = document.getElementById("loading-strip");
  const btn = document.getElementById("btn-analyze");
  const lbl = document.getElementById("btn-analyze-label");
  const sScan = document.getElementById("step-scan");
  const sExt = document.getElementById("step-extract");
  const sGuard = document.getElementById("step-guard");

  if (!step) {
    strip.classList.add("hidden");
    btn.disabled = false;
    lbl.textContent = "Analyze";
    return;
  }

  strip.classList.remove("hidden");
  btn.disabled = true;
  lbl.textContent = "Analyzing…";

  const order = ["scan", "extract", "guard"];
  const idx = order.indexOf(step);
  [sScan, sExt, sGuard].forEach((node, i) => {
    node.classList.toggle("is-active", i === idx);
    node.classList.toggle("is-done", i < idx);
  });
}

function renderModeIndicator() {
  const ind = document.getElementById("mode-indicator");
  const priv = document.getElementById("paste-privacy");
  if (!ind || !priv) return;

  ind.textContent = "";
  const isHybrid = state.config.analysis_mode === "hybrid_llm";
  ind.appendChild(el("span", { className: `mode-dot${isHybrid ? " mode-dot--hybrid" : ""}` }));
  ind.appendChild(document.createTextNode(isHybrid ? "Hybrid AI mode" : "Rule engine"));

  priv.textContent = isHybrid
    ? "In Hybrid AI mode, your message text is sent to the configured AI provider to be analyzed. Nothing is stored for guests."
    : "Runs locally in rule mode — nothing is sent to an AI provider or stored on the server.";
}

function renderSamples() {
  const grid = document.getElementById("samples-grid");
  const modalList = document.getElementById("samples-modal-list");

  const makeHandler = (sample) => async () => {
    closeSamplesModal();
    if (Object.keys(state.editedBrief).length > 0) {
      const ok = window.confirm("Replace your current edited brief with this sample?");
      if (!ok) return;
    }
    const input = document.getElementById("source-input");
    input.value = sample.text;
    updateCharCount();
    await runAnalysis(sample.text);
  };

  if (grid) {
    grid.textContent = "";
    for (const s of state.samples) {
      grid.appendChild(
        el("button", { type: "button", className: "sample-snippet", onClick: makeHandler(s) }, [
          el("div", { className: "sample-snippet-top" }, [
            el("span", { className: "sample-title", text: s.title }),
            el("span", { className: "sample-channel", text: s.channel }),
          ]),
          el("p", { className: "sample-excerpt", text: `“${s.preview}”` }),
          el("span", { className: "sample-cta", text: "Analyze sample →" }),
        ])
      );
    }
  }

  if (modalList) {
    modalList.textContent = "";
    for (const s of state.samples) {
      modalList.appendChild(
        el("button", { type: "button", className: "dialog-sample-btn", onClick: makeHandler(s) }, [
          el("div", { className: "sample-snippet-top" }, [
            el("span", { className: "sample-title", text: s.title }),
            el("span", { className: "sample-channel", text: s.channel }),
          ]),
          el("p", { className: "sample-excerpt", text: s.preview }),
        ])
      );
    }
  }
}

function openSamplesModal() {
  const modal = document.getElementById("samples-modal");
  if (!modal) return;
  lastFocusedBeforeModal = document.activeElement;
  modal.classList.remove("hidden");
  const closeBtn = document.getElementById("samples-modal-close");
  if (closeBtn) closeBtn.focus();
}

function closeSamplesModal() {
  const modal = document.getElementById("samples-modal");
  if (!modal || modal.classList.contains("hidden")) return;
  modal.classList.add("hidden");
  if (lastFocusedBeforeModal && typeof lastFocusedBeforeModal.focus === "function") {
    lastFocusedBeforeModal.focus();
  }
  lastFocusedBeforeModal = null;
}

function renderTabs() {
  const ws = document.getElementById("workspace-view");
  const desktopHost = document.getElementById("ws-tabs");
  const mobileBar = document.getElementById("mobile-bar");
  const reviewPanel = document.getElementById("panel-review");
  const briefPanel = document.getElementById("panel-brief");
  const checklistPanel = document.getElementById("panel-checklist");
  const questionsPanel = document.getElementById("panel-questions");
  if (!ws || !desktopHost || !mobileBar || !state.analysis) return;

  ws.dataset.mobileTab = state.mobileTab;
  const activePanelTab = isDesktop() ? state.desktopTab : state.mobileTab;
  reviewPanel.classList.toggle("hidden", activePanelTab !== "review");
  briefPanel.classList.toggle("hidden", activePanelTab !== "brief");
  if (checklistPanel) checklistPanel.classList.toggle("hidden", activePanelTab !== "checklist");
  if (questionsPanel) questionsPanel.classList.toggle("hidden", activePanelTab !== "questions");

  // Desktop tabs
  desktopHost.textContent = "";
  const desktopDefs = [
    { key: "review", label: "Review", count: state.analysis.items.length },
    { key: "brief", label: "Brief", count: null },
    { key: "checklist", label: "Checklist", count: state.checklist.length },
    { key: "questions", label: "Ask", count: state.questions.length },
  ];
  for (const t of desktopDefs) {
    desktopHost.appendChild(
      el("button", {
        type: "button",
        id: `tab-${t.key}`,
        role: "tab",
        className: `ws-tab${state.desktopTab === t.key ? " is-active" : ""}`,
        "aria-selected": state.desktopTab === t.key ? "true" : "false",
        "aria-controls": `panel-${t.key}`,
        onClick: () => {
          state.desktopTab = t.key;
          if (t.key !== "review") {
            state.activeItemId = null;
            state.lockedItemId = null;
          }
          renderTabs();
          if (t.key === "brief") renderBriefPanel();
          if (t.key === "checklist") renderChecklistPanel();
          if (t.key === "questions") renderQuestionsPanel();
          scheduleThreadDraw();
        },
      }, [
        t.label,
        t.count !== null ? el("span", { className: "ws-tab-count tabular", text: String(t.count) }) : null,
      ])
    );
  }

  // Mobile sticky score + tabs
  const stats = state.analysis.verification_stats;
  const scoreTone =
    stats.readiness_score < 40 ? "missing" : stats.readiness_score < 75 ? "unclear" : "confirmed";

  mobileBar.textContent = "";
  mobileBar.appendChild(
    el("div", { className: "mobile-score-row" }, [
      el("span", {
        className: `mobile-score-val score-number--${scoreTone} tabular`,
        text: `${stats.readiness_score}`,
      }),
      el("span", { className: "mobile-score-lbl", text: stats.readiness_label }),
      el("button", {
        type: "button",
        className: "btn-ghost mobile-score-btn",
        onClick: () => {
          state.scoreBreakdownOpen = !state.scoreBreakdownOpen;
          renderTabs();
        },
      }, [state.scoreBreakdownOpen ? "Hide scoring" : "How it’s scored"]),
    ])
  );
  mobileBar.appendChild(
    el("p", {
      className: "mobile-score-counts tabular",
      text: `${stats.confirmed} confirmed · ${stats.unclear} unclear · ${stats.missing} missing (10 fields)`,
    })
  );
  if (state.scoreBreakdownOpen) {
    mobileBar.appendChild(
      el("p", {
        className: "mobile-score-counts",
        text: `Confirmed = 10, Unclear = 5, Missing = 0 across 10 fields.${stats.score_capped ? " Capped at 74 until Deliverables, Timeline & Budget are Confirmed." : ""}`,
      })
    );
  }

  const mTabs = el("div", { className: "mobile-tabs", role: "tablist", "aria-label": "Mobile workspace views" });
  const mobileDefs = [
    { key: "source", label: "Source" },
    { key: "review", label: "Review" },
    { key: "brief", label: "Brief" },
    { key: "checklist", label: "Checklist" },
    { key: "questions", label: "Ask" },
  ];
  for (const t of mobileDefs) {
    mTabs.appendChild(
      el("button", {
        type: "button",
        role: "tab",
        className: `ws-tab${state.mobileTab === t.key ? " is-active" : ""}`,
        "aria-selected": state.mobileTab === t.key ? "true" : "false",
        onClick: () => {
          state.mobileTab = t.key;
          if (t.key !== "source") {
            state.desktopTab = t.key;
          }
          renderTabs();
          if (t.key === "brief") renderBriefPanel();
          if (t.key === "checklist") renderChecklistPanel();
          if (t.key === "questions") renderQuestionsPanel();
          if (t.key === "source") renderSourcePane();
        },
      }, [t.label])
    );
  }
  mobileBar.appendChild(mTabs);
}

function renderWorkspace() {
  renderSourcePane();
  renderScoreHeader();
  renderTabs();
  renderReviewPanel();
  renderBriefPanel();
  renderChecklistPanel();
  renderQuestionsPanel();
  scheduleThreadDraw();
}

function hydrateDraft(draft) {
  state.sourceText = draft.sourceText || "";
  state.analysis = draft.analysis || null;
  state.overrides = draft.overrides ? { ...draft.overrides } : {};
  state.editedBrief = draft.editedBrief ? { ...draft.editedBrief } : {};
  state.checklist = Array.isArray(draft.checklist) ? draft.checklist.map((c) => ({ ...c })) : [];
  state.questions = Array.isArray(draft.questions) ? draft.questions.map((q) => ({ ...q })) : [];
  state.questionTone = draft.questionTone === "formal" ? "formal" : "casual";
  state.questionEdits = draft.questionEdits ? JSON.parse(JSON.stringify(draft.questionEdits)) : {};
  state.filter = "all";
  state.activeItemId = null;
  state.lockedItemId = null;
  state.scoreBreakdownOpen = false;
  state.desktopTab = "review";
  state.mobileTab = "review";
  const input = document.getElementById("source-input");
  if (input) input.value = state.sourceText;
  updateCharCount();
  setView("workspace");
  showToast(`Loaded draft: ${draft.title}`);
}

async function runAnalysis(rawText, { preserveEdits = false } = {}) {
  showPasteError("");
  const max = state.config.max_text_length || 20000;

  if (!rawText || !rawText.trim()) {
    showPasteError("Paste a client message before analyzing.");
    document.getElementById("source-input").focus();
    return;
  }
  if (rawText.length > max) {
    showPasteError(
      `Message is ${rawText.length.toLocaleString()} characters long. The limit is ${max.toLocaleString()} — shorten it and try again.`
    );
    return;
  }

  state.loading = true;
  setLoadingStep("scan");

  try {
    setLoadingStep("extract");
    const data = await apiPost("/api/analyze", {
      text: rawText,
      custom_vague_words: state.customVagueWords,
    });
    setLoadingStep("guard");

    state.sourceText = rawText;
    state.analysis = data;
    state.filter = "all";
    state.activeItemId = null;
    state.lockedItemId = null;
    state.scoreBreakdownOpen = false;
    state.checklist = (data.checklist || []).map((c) => ({ ...c }));
    state.questions = (data.questions || []).map((q) => ({ ...q }));
    state.questionEdits = {};
    if (!preserveEdits) {
      state.overrides = {};
      state.editedBrief = {};
      state.desktopTab = "review";
      state.mobileTab = "review";
    }

    setView("workspace");
    if (!preserveEdits) window.scrollTo({ top: 0, behavior: "instant" });
    showToast(`Analyzed — score ${data.verification_stats.readiness_score} (${data.verification_stats.readiness_label})`);
  } catch (err) {
    showPasteError(err.message || "Could not analyze message. Please try again.");
  } finally {
    state.loading = false;
    setLoadingStep(null);
  }
}

async function init() {
  loadInitialTheme();
  state.customVagueWords = loadCustomVagueWords();
  bindThreadListeners();

  // Wire global events
  document.getElementById("btn-theme").addEventListener("click", toggleTheme);

  document.getElementById("btn-home").addEventListener("click", () => {
    setView("paste");
  });

  document.getElementById("btn-edit-source").addEventListener("click", () => {
    const input = document.getElementById("source-input");
    input.value = state.sourceText;
    updateCharCount();
    setView("paste");
    input.focus();
  });

  document.getElementById("btn-samples").addEventListener("click", openSamplesModal);
  document.getElementById("samples-modal-close").addEventListener("click", closeSamplesModal);
  document.getElementById("samples-modal").addEventListener("click", (ev) => {
    if (ev.target.id === "samples-modal") closeSamplesModal();
  });

  // Dictionary & Drafts drawers
  document.getElementById("btn-dictionary").addEventListener("click", () => {
    closeExportMenu();
    openDictionaryDrawer(async () => {
      const hasEdits = Object.keys(state.editedBrief).length > 0;
      const preserveEdits = hasEdits
        ? !window.confirm("Overwrite your manual brief edits with the new analysis? Click Cancel to keep your edits.")
        : false;
      await runAnalysis(state.sourceText, { preserveEdits });
    });
  });
  document.getElementById("dict-drawer-close").addEventListener("click", closeDrawers);
  document.getElementById("dict-drawer-backdrop").addEventListener("click", (ev) => {
    if (ev.target.id === "dict-drawer-backdrop") closeDrawers();
  });

  document.getElementById("btn-drafts").addEventListener("click", () => {
    closeExportMenu();
    openDraftsDrawer(hydrateDraft);
  });
  document.getElementById("drafts-drawer-close").addEventListener("click", closeDrawers);
  document.getElementById("drafts-drawer-backdrop").addEventListener("click", (ev) => {
    if (ev.target.id === "drafts-drawer-backdrop") closeDrawers();
  });

  // Export popover
  document.getElementById("btn-export").addEventListener("click", (ev) => {
    ev.stopPropagation();
    toggleExportMenu();
  });
  document.addEventListener("click", (ev) => {
    const wrap = document.getElementById("export-wrap");
    if (wrap && !wrap.contains(ev.target)) {
      closeExportMenu();
    }
  });

  document.getElementById("source-sheet-backdrop").addEventListener("click", (ev) => {
    if (ev.target.id === "source-sheet-backdrop") closeSourceSheet();
  });

  document.getElementById("source-input").addEventListener("input", () => {
    updateCharCount();
    showPasteError("");
  });

  document.getElementById("btn-clear-input").addEventListener("click", () => {
    const input = document.getElementById("source-input");
    input.value = "";
    updateCharCount();
    showPasteError("");
    input.focus();
  });

  document.getElementById("paste-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (state.loading) return;
    await runAnalysis(document.getElementById("source-input").value);
  });

  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") {
      const exportMenu = document.getElementById("export-menu");
      if (exportMenu && !exportMenu.classList.contains("hidden")) {
        closeExportMenu();
        return;
      }
      if (isAnyDrawerOpen()) {
        closeDrawers();
        return;
      }
      if (isSourceSheetOpen()) {
        closeSourceSheet();
        return;
      }
      const samplesModal = document.getElementById("samples-modal");
      if (samplesModal && !samplesModal.classList.contains("hidden")) {
        closeSamplesModal();
        return;
      }
      if (state.lockedItemId) {
        state.lockedItemId = null;
        state.activeItemId = null;
        syncActiveHighlights();
        scheduleThreadDraw();
      }
    }
  });

  window.addEventListener("resize", () => {
    if (state.view === "workspace") {
      renderTabs();
      scheduleThreadDraw();
    }
  });

  subscribe((topic) => {
    if (topic === "activeItem") {
      syncActiveHighlights();
      scheduleThreadDraw();
    } else if (topic === "items") {
      renderSourcePane();
      renderReviewPanel();
      renderBriefPanel();
      scheduleThreadDraw();
    } else if (topic === "theme") {
      scheduleThreadDraw();
    }
  });

  // Load config & samples from backend
  try {
    const [cfg, samplesData] = await Promise.all([
      apiGet("/api/config"),
      apiGet("/api/samples"),
    ]);
    state.config = cfg;
    if (cfg.csrf_token) state.csrfToken = cfg.csrf_token;
    state.samples = samplesData.samples || [];
    renderModeIndicator();
    renderSamples();
    updateCharCount();
  } catch (err) {
    showPasteError("Could not reach the BriefReady server. Refresh the page and try again.");
  }
}

init();
