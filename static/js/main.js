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
  syncDictionaryFromServer,
  refreshCloudDrafts,
  toggleExportMenu,
  closeExportMenu,
  openDraftsDrawer,
  openDictionaryDrawer,
  closeDrawers,
  isAnyDrawerOpen,
} from "./export.js";
import {
  hydrateGuestSessionHistory,
  refreshHistory,
  recordProjectInHistory,
  setSidebarOpen,
  renderSidebar,
  hasShownGuestReminder,
  markGuestReminderShown,
} from "./sidebar.js";
import {
  hasCompletedTour,
  startTour,
  endTour,
  isTourActive,
} from "./tour.js";

let lastFocusedBeforeModal = null;
let authMode = "login"; // "login" | "register"

function readInitialAuthMode() {
  const meta = document.querySelector('meta[name="initial-auth-mode"]');
  const val = meta ? (meta.getAttribute("content") || "").trim().toLowerCase() : "";
  return val === "register" || val === "login" ? val : "";
}

function getSidebarCallbacks() {
  return {
    onNewBrief: () => startNewBrief(),
    onSelectProject: (draft) => hydrateDraft(draft),
    onRequestAuth: (mode = "login") => openAuthModal(mode),
    onStartTour: () =>
      startTour(() => {
        setView("paste");
        if (window.innerWidth >= 1200) {
          setSidebarOpen(true);
        }
      }),
  };
}

function refreshSidebarUI() {
  renderSidebar(getSidebarCallbacks());
}

function startNewBrief() {
  if (Object.keys(state.editedBrief).length > 0) {
    const ok = window.confirm("Start a new brief and clear your current manual edits?");
    if (!ok) return;
  }
  state.sourceText = "";
  state.replyText = "";
  state.replyOpen = false;
  state.animateScoreFrom = null;
  state.analysis = null;
  state.overrides = {};
  state.editedBrief = {};
  state.checklist = [];
  state.questions = [];
  state.questionEdits = {};
  state.currentProjectId = null;
  state.activeItemId = null;
  state.lockedItemId = null;
  state.scoreBreakdownOpen = false;
  const input = document.getElementById("source-input");
  if (input) {
    input.value = "";
    updateCharCount();
  }
  showPasteError("");
  setView("paste");
  refreshSidebarUI();
  if (input) input.focus();
}

function openGuestReminderModal() {
  const modal = document.getElementById("guest-reminder-modal");
  if (!modal) return;
  markGuestReminderShown();
  lastFocusedBeforeModal = document.activeElement;
  modal.classList.remove("hidden");
  const laterBtn = document.getElementById("guest-reminder-later");
  if (laterBtn) laterBtn.focus();
}

function closeGuestReminderModal() {
  const modal = document.getElementById("guest-reminder-modal");
  if (!modal || modal.classList.contains("hidden")) return;
  modal.classList.add("hidden");
  if (lastFocusedBeforeModal && typeof lastFocusedBeforeModal.focus === "function") {
    lastFocusedBeforeModal.focus();
  }
  lastFocusedBeforeModal = null;
}

function setView(view) {
  state.view = view;
  const pasteView = document.getElementById("paste-view");
  const wsView = document.getElementById("workspace-view");
  const editSourceBtn = document.getElementById("btn-edit-source");

  pasteView.classList.toggle("hidden", view !== "paste");
  wsView.classList.toggle("hidden", view !== "workspace");
  editSourceBtn.classList.toggle("hidden", view !== "workspace");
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

/* --------------------------------------------------------------------------
   Accounts: Auth Modal & Account Menu Popover
   -------------------------------------------------------------------------- */

function updateAuthUI() {
  const btn = document.getElementById("btn-auth");
  const label = document.getElementById("auth-btn-label");
  const googleBtn = document.getElementById("btn-google-signin");
  const googleNote = document.getElementById("auth-google-note");
  if (btn && label) {
    if (state.user) {
      const shortName = (state.user.name || state.user.email || "Account").split(" ")[0].slice(0, 14);
      label.textContent = shortName;
      btn.setAttribute("aria-label", `Account menu for ${state.user.name || state.user.email}`);
      btn.setAttribute("aria-haspopup", "menu");
      btn.setAttribute("aria-expanded", "false");
    } else {
      label.textContent = "Sign in";
      btn.setAttribute("aria-label", "Sign in");
      btn.setAttribute("aria-haspopup", "dialog");
      btn.removeAttribute("aria-expanded");
    }
  }
  if (googleBtn && googleNote) {
    const enabled = Boolean(state.config.google_enabled);
    googleBtn.disabled = !enabled;
    if (enabled) {
      googleNote.classList.add("hidden");
      googleNote.textContent = "";
    } else {
      googleNote.classList.remove("hidden");
      googleNote.textContent =
        "Google sign-in is disabled on this server because GOOGLE_CLIENT_ID is not configured. Use email/password above or continue in Guest Mode.";
    }
  }
}

function setAuthMode(mode) {
  authMode = mode === "register" ? "register" : "login";
  const isReg = authMode === "register";
  document.getElementById("auth-modal-title").textContent = isReg
    ? "Create your account"
    : "Sign in to BriefReady";
  document.getElementById("auth-tab-login").classList.toggle("is-active", !isReg);
  document.getElementById("auth-tab-login").setAttribute("aria-pressed", !isReg ? "true" : "false");
  document.getElementById("auth-tab-register").classList.toggle("is-active", isReg);
  document.getElementById("auth-tab-register").setAttribute("aria-pressed", isReg ? "true" : "false");
  document.getElementById("auth-name-field").classList.toggle("hidden", !isReg);
  document.getElementById("auth-submit-btn").textContent = isReg ? "Create account" : "Sign in";
  document.getElementById("auth-password").setAttribute("autocomplete", isReg ? "new-password" : "current-password");
  showAuthError("");
}

function showAuthError(message) {
  const box = document.getElementById("auth-error");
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

function openAuthModal(mode = "login") {
  const modal = document.getElementById("auth-modal");
  if (!modal) return;
  closeAccountMenu();
  closeExportMenu();
  lastFocusedBeforeModal = document.activeElement;
  setAuthMode(mode);
  updateAuthUI();
  modal.classList.remove("hidden");
  const focusTarget = document.getElementById(mode === "register" ? "auth-name" : "auth-email");
  if (focusTarget) focusTarget.focus();
}

function closeAuthModal() {
  const modal = document.getElementById("auth-modal");
  if (!modal || modal.classList.contains("hidden")) return;
  modal.classList.add("hidden");
  showAuthError("");
  if (lastFocusedBeforeModal && typeof lastFocusedBeforeModal.focus === "function") {
    lastFocusedBeforeModal.focus();
  }
  lastFocusedBeforeModal = null;
}

function closeAccountMenu() {
  const menu = document.getElementById("account-menu");
  const btn = document.getElementById("btn-auth");
  if (menu) menu.classList.add("hidden");
  if (btn && state.user) btn.setAttribute("aria-expanded", "false");
}

function toggleAccountMenu() {
  const menu = document.getElementById("account-menu");
  const btn = document.getElementById("btn-auth");
  if (!menu || !btn || !state.user) return;
  if (!menu.classList.contains("hidden")) {
    closeAccountMenu();
    return;
  }
  closeExportMenu();
  menu.textContent = "";
  menu.appendChild(
    el("div", { className: "account-menu-head" }, [
      el("span", { className: "account-menu-name", text: state.user.name }),
      el("span", { className: "muted-note account-menu-email", text: state.user.email }),
    ])
  );
  menu.appendChild(
    el("button", {
      type: "button",
      role: "menuitem",
      className: "export-menu-item",
      onClick: () => {
        closeAccountMenu();
        openDraftsDrawer(hydrateDraft, () => openAuthModal("login"));
      },
    }, [icon("cloud", 15), el("span", { text: "Account drafts" })])
  );
  menu.appendChild(
    el("button", {
      type: "button",
      role: "menuitem",
      className: "export-menu-item",
      onClick: async () => {
        closeAccountMenu();
        try {
          const res = await apiPost("/auth/logout", {});
          if (res.csrf_token) state.csrfToken = res.csrf_token;
          state.user = null;
          state.cloudDrafts = [];
          state.currentProjectId = null;
          state.customVagueWords = loadCustomVagueWords();
          hydrateGuestSessionHistory();
          updateAuthUI();
          refreshSidebarUI();
          showToast("Signed out");
        } catch (err) {
          showToast(err.message || "Could not sign out");
        }
      },
    }, [icon("logOut", 15), el("span", { text: "Sign out" })])
  );
  menu.classList.remove("hidden");
  btn.setAttribute("aria-expanded", "true");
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
      typeof stats.previous_score === "number"
        ? el("span", {
            className: `score-delta tabular${stats.score_delta >= 0 ? " score-delta--up" : " score-delta--down"}`,
            text: `${stats.previous_score} → ${stats.readiness_score}`,
          })
        : null,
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
          if (t.key === "source") renderSourceWithReplyHandlers();
        },
      }, [t.label])
    );
  }
  mobileBar.appendChild(mTabs);
}

function renderSourceWithReplyHandlers() {
  renderSourcePane(
    async (replyText) => {
      const cleaned = (replyText || "").trim();
      if (!cleaned) {
        showToast("Paste a client reply first");
        return;
      }
      const prevScore = state.analysis
        ? state.analysis.verification_stats.readiness_score
        : null;
      await runAnalysis(state.sourceText, {
        replyText: cleaned,
        preserveEdits: true,
        animateFrom: prevScore,
      });
    },
    async () => {
      const prevScore = state.analysis
        ? state.analysis.verification_stats.readiness_score
        : null;
      state.replyText = "";
      state.replyOpen = false;
      await runAnalysis(state.sourceText, {
        replyText: "",
        preserveEdits: true,
        animateFrom: prevScore,
      });
    }
  );
}

function renderWorkspace() {
  renderSourceWithReplyHandlers();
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
  state.replyText = draft.replyText || "";
  state.replyOpen = false;
  state.animateScoreFrom = null;
  state.analysis = draft.analysis || null;
  state.currentProjectId = draft.id || null;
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
  refreshSidebarUI();
  showToast(`Loaded: ${draft.title}`);
}

async function runAnalysis(
  rawText,
  { preserveEdits = false, replyText = null, animateFrom = null } = {}
) {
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
  const effectiveReply = replyText !== null ? replyText : "";
  if (effectiveReply.length > max) {
    showToast(`Reply exceeds ${max.toLocaleString()} characters.`);
    return;
  }

  state.loading = true;
  setLoadingStep("scan");

  try {
    setLoadingStep("extract");
    const body = {
      text: rawText,
      custom_vague_words: state.customVagueWords,
    };
    if (effectiveReply.trim()) {
      body.reply_text = effectiveReply;
    }
    const data = await apiPost("/api/analyze", body);
    setLoadingStep("guard");

    state.sourceText = rawText;
    state.replyText = effectiveReply;
    if (replyText !== null) state.replyOpen = false;
    state.animateScoreFrom = typeof animateFrom === "number" ? animateFrom : null;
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

    // Record analyzed brief in sidebar history (SQLite when signed in, sessionStorage for guests)
    await recordProjectInHistory({ isUpdate: Boolean(preserveEdits && state.currentProjectId) });
    refreshSidebarUI();

    setView("workspace");
    if (!preserveEdits) window.scrollTo({ top: 0, behavior: "instant" });
    const stats = data.verification_stats;
    if (typeof stats.previous_score === "number") {
      showToast(`Score updated: ${stats.previous_score} → ${stats.readiness_score} (${stats.readiness_label})`);
    } else {
      showToast(`Analyzed — score ${stats.readiness_score} (${stats.readiness_label})`);
    }

    // One-time guest reminder modal after first Analyze click in this session
    if (!state.user && !hasShownGuestReminder() && !isTourActive()) {
      window.setTimeout(openGuestReminderModal, 320);
    }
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
  hydrateGuestSessionHistory();
  setSidebarOpen(window.innerWidth >= 1200);
  bindThreadListeners();
  refreshSidebarUI();

  // Sidebar toggle & overlay backdrop
  document.getElementById("btn-sidebar-toggle").addEventListener("click", () => {
    setSidebarOpen(!state.sidebarOpen);
    scheduleThreadDraw();
  });
  document.getElementById("sidebar-backdrop").addEventListener("click", () => {
    setSidebarOpen(false);
  });

  // One-time guest reminder modal controls
  document.getElementById("guest-reminder-close").addEventListener("click", closeGuestReminderModal);
  document.getElementById("guest-reminder-later").addEventListener("click", closeGuestReminderModal);
  document.getElementById("guest-reminder-modal").addEventListener("click", (ev) => {
    if (ev.target.id === "guest-reminder-modal") closeGuestReminderModal();
  });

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
    closeAccountMenu();
    openDraftsDrawer(hydrateDraft, () => openAuthModal("login"));
  });
  document.getElementById("drafts-drawer-close").addEventListener("click", closeDrawers);
  document.getElementById("drafts-drawer-backdrop").addEventListener("click", (ev) => {
    if (ev.target.id === "drafts-drawer-backdrop") closeDrawers();
  });

  // Auth dialog & account menu
  document.getElementById("btn-auth").addEventListener("click", (ev) => {
    ev.stopPropagation();
    if (state.user) {
      toggleAccountMenu();
    } else {
      openAuthModal("login");
    }
  });
  document.getElementById("auth-modal-close").addEventListener("click", closeAuthModal);
  document.getElementById("auth-modal").addEventListener("click", (ev) => {
    if (ev.target.id === "auth-modal") closeAuthModal();
  });
  document.getElementById("auth-tab-login").addEventListener("click", () => setAuthMode("login"));
  document.getElementById("auth-tab-register").addEventListener("click", () => setAuthMode("register"));
  document.getElementById("btn-google-signin").addEventListener("click", () => {
    if (!state.config.google_enabled) return;
    window.location.href = "/auth/google";
  });
  document.getElementById("auth-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    showAuthError("");
    const email = document.getElementById("auth-email").value.trim();
    const password = document.getElementById("auth-password").value;
    const name = document.getElementById("auth-name").value.trim();
    const submitBtn = document.getElementById("auth-submit-btn");
    submitBtn.disabled = true;
    try {
      const res =
        authMode === "register"
          ? await apiPost("/auth/register", { name, email, password })
          : await apiPost("/auth/login", { email, password });
      if (res.csrf_token) state.csrfToken = res.csrf_token;
      state.user = res.user;
      updateAuthUI();
      refreshSidebarUI();
      closeAuthModal();
      document.getElementById("auth-form").reset();
      await Promise.all([syncDictionaryFromServer(), refreshCloudDrafts()]);
      refreshSidebarUI();
      showToast(authMode === "register" ? `Account created — welcome, ${res.user.name}` : `Signed in as ${res.user.name}`);
      if (window.location.pathname === "/signup") {
        window.history.replaceState({}, "", "/app");
      }
    } catch (err) {
      showAuthError(err.message || "Authentication failed.");
    } finally {
      submitBtn.disabled = false;
    }
  });

  // Export popover
  document.getElementById("btn-export").addEventListener("click", (ev) => {
    ev.stopPropagation();
    closeAccountMenu();
    if (!state.analysis) {
      showToast("Analyze a message first to export or save");
      return;
    }
    toggleExportMenu();
  });
  document.addEventListener("click", (ev) => {
    const wrap = document.getElementById("export-wrap");
    if (wrap && !wrap.contains(ev.target)) {
      closeExportMenu();
    }
    const accWrap = document.getElementById("account-wrap");
    if (accWrap && !accWrap.contains(ev.target)) {
      closeAccountMenu();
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
      const accMenu = document.getElementById("account-menu");
      if (accMenu && !accMenu.classList.contains("hidden")) {
        closeAccountMenu();
        return;
      }
      const guestReminder = document.getElementById("guest-reminder-modal");
      if (guestReminder && !guestReminder.classList.contains("hidden")) {
        closeGuestReminderModal();
        return;
      }
      const authModal = document.getElementById("auth-modal");
      if (authModal && !authModal.classList.contains("hidden")) {
        closeAuthModal();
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
      renderSourceWithReplyHandlers();
      renderReviewPanel();
      renderBriefPanel();
      scheduleThreadDraw();
    } else if (topic === "theme") {
      scheduleThreadDraw();
    } else if (topic === "history") {
      refreshSidebarUI();
    }
  });

  // Load config, samples, and current auth session from backend
  try {
    const [cfg, samplesData, meData] = await Promise.all([
      apiGet("/api/config"),
      apiGet("/api/samples"),
      apiGet("/api/me"),
    ]);
    state.config = cfg;
    if (meData.csrf_token || cfg.csrf_token) {
      state.csrfToken = meData.csrf_token || cfg.csrf_token;
    }
    state.user = meData.user || null;
    state.samples = samplesData.samples || [];
    renderModeIndicator();
    renderSamples();
    updateAuthUI();
    updateCharCount();
    if (state.user) {
      await Promise.all([syncDictionaryFromServer(), refreshHistory()]);
    }
    refreshSidebarUI();

    const params = new URLSearchParams(window.location.search);
    if (params.get("auth") === "signed_in" && state.user) {
      showToast(`Signed in as ${state.user.name}`);
      window.history.replaceState({}, "", "/app");
    } else if (params.get("auth_error")) {
      showToast("Google sign-in could not be completed.");
      window.history.replaceState({}, "", "/app");
    }

    const queryAuthMode =
      params.get("auth") === "login" || params.get("auth") === "register"
        ? params.get("auth")
        : "";
    const initialAuthMode = readInitialAuthMode() || queryAuthMode;

    if (initialAuthMode && !state.user) {
      openAuthModal(initialAuthMode);
    } else if (!state.user && !hasCompletedTour()) {
      // Auto-open the 1/5 guide strictly once for first-time guest visitors (never for signed-in users).
      window.setTimeout(() => {
        if (!state.user && state.view === "paste" && !isAnyDrawerOpen()) {
          startTour(() => {
            setView("paste");
            if (window.innerWidth >= 1200) setSidebarOpen(true);
          });
        }
      }, 360);
    }
  } catch (err) {
    showPasteError("Could not reach the BriefReady server. Refresh the page and try again.");
  }
}

init();
