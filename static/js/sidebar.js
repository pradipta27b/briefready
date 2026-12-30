/**
 * Collapsible ChatGPT/Gemini-style Project History Sidebar with inline rename.
 * - Signed-in users: loads, saves, renames (PATCH /api/drafts/<id>/rename), and deletes in SQLite.
 * - Guest users: stores brief history in sessionStorage for the current tab only.
 */

import {
  state,
  apiGet,
  apiPost,
  apiPatch,
  apiDelete,
  el,
  icon,
  showToast,
} from "./state.js";

const SESSION_HISTORY_KEY = "briefready_guest_session_history";
const SESSION_REMINDER_KEY = "briefready_guest_reminder_shown";
const MAX_SESSION_ITEMS = 30;

let editingId = null;

/* --------------------------------------------------------------------------
   Guest sessionStorage history helpers (current tab only)
   -------------------------------------------------------------------------- */

export function loadGuestSessionHistory() {
  try {
    const raw = sessionStorage.getItem(SESSION_HISTORY_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeGuestSessionHistory(items) {
  try {
    sessionStorage.setItem(
      SESSION_HISTORY_KEY,
      JSON.stringify(items.slice(0, MAX_SESSION_ITEMS))
    );
  } catch {
    // Ignore quota errors silently
  }
}

export function hasShownGuestReminder() {
  try {
    return sessionStorage.getItem(SESSION_REMINDER_KEY) === "1";
  } catch {
    return false;
  }
}

export function markGuestReminderShown() {
  try {
    sessionStorage.setItem(SESSION_REMINDER_KEY, "1");
  } catch {
    // Ignore storage errors silently
  }
}

export function getHistoryItems() {
  return state.user ? state.cloudDrafts : state.sessionHistory;
}

export function hydrateGuestSessionHistory() {
  state.sessionHistory = loadGuestSessionHistory();
}

export async function refreshHistory() {
  if (state.user) {
    try {
      const res = await apiGet("/api/drafts");
      state.cloudDrafts = Array.isArray(res.drafts) ? res.drafts : [];
    } catch {
      state.cloudDrafts = [];
    }
  } else {
    state.sessionHistory = loadGuestSessionHistory();
  }
}

function buildProjectPayload(titleOverride = null) {
  const firstLine = (state.sourceText || "").trim().split(/\r?\n/)[0].slice(0, 64);
  return {
    title: (titleOverride || firstLine || "Untitled brief").trim().slice(0, 120),
    score: state.analysis.verification_stats.readiness_score,
    readinessLabel: state.analysis.verification_stats.readiness_label,
    sourceText: state.sourceText,
    replyText: state.replyText || "",
    analysis: state.analysis,
    overrides: { ...state.overrides },
    editedBrief: { ...state.editedBrief },
    checklist: state.checklist.map((c) => ({ ...c })),
    questionTone: state.questionTone,
    questionEdits: JSON.parse(JSON.stringify(state.questionEdits)),
    questions: state.questions.map((q) => ({ ...q })),
  };
}

/**
 * Automatically add or record the active analyzed brief into Project History
 * (SQLite for signed-in users, sessionStorage for guests).
 */
export async function recordProjectInHistory({ isUpdate = false } = {}) {
  if (!state.analysis || !state.sourceText.trim()) return null;

  const existingId = isUpdate ? state.currentProjectId : null;
  const existingItem = existingId
    ? getHistoryItems().find((i) => i.id === existingId)
    : null;
  const payload = buildProjectPayload(existingItem ? existingItem.title : null);

  if (state.user) {
    try {
      if (isUpdate && existingItem) {
        // Save updated analysis as a fresh revision or replace cleanly
        const res = await apiPost("/api/drafts", payload);
        if (existingItem.id && existingItem.id !== res.draft.id) {
          await apiDelete(`/api/drafts/${encodeURIComponent(existingItem.id)}`).catch(() => {});
        }
        state.cloudDrafts = [
          res.draft,
          ...state.cloudDrafts.filter((d) => d.id !== existingItem.id && d.id !== res.draft.id),
        ];
        state.currentProjectId = res.draft.id;
        return res.draft;
      }
      const res = await apiPost("/api/drafts", payload);
      state.cloudDrafts = [
        res.draft,
        ...state.cloudDrafts.filter((d) => d.id !== res.draft.id),
      ];
      state.currentProjectId = res.draft.id;
      return res.draft;
    } catch {
      return null;
    }
  }

  // Guest mode: store strictly in sessionStorage (clears when tab closes)
  const items = loadGuestSessionHistory();
  const id = isUpdate && existingId ? existingId : `sess_${Date.now()}`;
  const item = {
    id,
    savedAt: new Date().toISOString(),
    source: "session",
    ...payload,
  };
  const next = [item, ...items.filter((i) => i.id !== id)].slice(0, MAX_SESSION_ITEMS);
  writeGuestSessionHistory(next);
  state.sessionHistory = next;
  state.currentProjectId = id;
  return item;
}

export async function renameProject(id, rawTitle) {
  const cleanTitle = String(rawTitle || "").replace(/\s+/g, " ").trim().slice(0, 120);
  if (!cleanTitle) {
    editingId = null;
    return false;
  }

  if (state.user) {
    try {
      const res = await apiPatch(`/api/drafts/${encodeURIComponent(id)}/rename`, {
        title: cleanTitle,
      });
      state.cloudDrafts = state.cloudDrafts.map((d) =>
        d.id === id
          ? { ...d, title: res.draft.title, savedAt: res.draft.savedAt || d.savedAt }
          : d
      );
      editingId = null;
      showToast(`Renamed to “${res.draft.title}”`);
      return true;
    } catch (err) {
      editingId = null;
      showToast(err.message || "Could not rename project");
      return false;
    }
  }

  const next = loadGuestSessionHistory().map((item) =>
    item.id === id
      ? { ...item, title: cleanTitle, savedAt: new Date().toISOString() }
      : item
  );
  writeGuestSessionHistory(next);
  state.sessionHistory = next;
  editingId = null;
  showToast(`Renamed to “${cleanTitle}”`);
  return true;
}

export async function deleteProject(id) {
  if (state.user) {
    try {
      await apiDelete(`/api/drafts/${encodeURIComponent(id)}`);
      state.cloudDrafts = state.cloudDrafts.filter((d) => d.id !== id);
      if (state.currentProjectId === id) state.currentProjectId = null;
      showToast("Project deleted");
      return true;
    } catch (err) {
      showToast(err.message || "Could not delete project");
      return false;
    }
  }

  const next = loadGuestSessionHistory().filter((item) => item.id !== id);
  writeGuestSessionHistory(next);
  state.sessionHistory = next;
  if (state.currentProjectId === id) state.currentProjectId = null;
  showToast("Removed from session history");
  return true;
}

/* --------------------------------------------------------------------------
   Sidebar DOM Renderer
   -------------------------------------------------------------------------- */

function formatShortTime(iso) {
  if (!iso) return "";
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return "";
  return dt.toLocaleString(undefined, { month: "short", day: "numeric" });
}

export function setSidebarOpen(open) {
  state.sidebarOpen = Boolean(open);
  const shell = document.getElementById("app-shell");
  const backdrop = document.getElementById("sidebar-backdrop");
  const toggleBtn = document.getElementById("btn-sidebar-toggle");
  if (shell) shell.classList.toggle("is-sidebar-collapsed", !state.sidebarOpen);
  if (backdrop) {
    const isOverlay = window.innerWidth < 1200;
    backdrop.classList.toggle("hidden", !(state.sidebarOpen && isOverlay));
  }
  if (toggleBtn) {
    toggleBtn.setAttribute("aria-expanded", state.sidebarOpen ? "true" : "false");
    toggleBtn.setAttribute(
      "aria-label",
      state.sidebarOpen ? "Collapse project history sidebar" : "Open project history sidebar"
    );
  }
}

export function renderSidebar({ onNewBrief, onSelectProject, onRequestAuth, onStartTour }) {
  const listHost = document.getElementById("sidebar-project-list");
  const banner = document.getElementById("sidebar-guest-banner");
  const countEl = document.getElementById("sidebar-project-count");
  const headingEl = document.getElementById("sidebar-section-label");
  if (!listHost) return;

  const items = getHistoryItems();

  if (banner) {
    banner.textContent = "";
    if (!state.user) {
      banner.classList.remove("hidden");
      banner.appendChild(
        el("p", { className: "sidebar-guest-text" }, [
          "Guest session only — closing this tab clears history. ",
          el(
            "button",
            {
              type: "button",
              className: "sidebar-inline-link",
              onClick: () => onRequestAuth && onRequestAuth("login"),
            },
            ["Sign in"]
          ),
          " or ",
          el("a", { href: "/signup", className: "sidebar-inline-link" }, [
            "create a free account",
          ]),
          " to save permanently.",
        ])
      );
    } else {
      banner.classList.add("hidden");
    }
  }

  if (headingEl) {
    headingEl.textContent = state.user ? "Saved briefs" : "This session";
  }
  if (countEl) {
    countEl.textContent = String(items.length);
  }

  listHost.textContent = "";

  if (items.length === 0) {
    listHost.appendChild(
      el("li", {
        className: "sidebar-empty",
        text: state.user
          ? "Analyze a message to save your first project."
          : "Analyzed briefs in this tab will appear here.",
      })
    );
  } else {
    for (const item of items) {
      const isCurrent = state.currentProjectId === item.id;
      const isEditing = editingId === item.id;
      const score = typeof item.score === "number" ? item.score : 0;
      const tone = score < 40 ? "missing" : score < 75 ? "unclear" : "confirmed";

      const li = el("li", {
        className: `sidebar-item${isCurrent ? " is-active" : ""}`,
      });

      if (isEditing) {
        const input = el("input", {
          type: "text",
          id: `rename-input-${item.id}`,
          name: `rename-input-${item.id}`,
          className: "sidebar-rename-input",
          maxlength: "120",
          "aria-label": "Rename project",
        });
        input.value = item.title || "";

        let settled = false;
        const commit = async () => {
          if (settled) return;
          settled = true;
          const val = input.value.trim();
          if (val && val !== item.title) {
            await renameProject(item.id, val);
          } else {
            editingId = null;
          }
          renderSidebar({ onNewBrief, onSelectProject, onRequestAuth, onStartTour });
        };

        input.addEventListener("keydown", (ev) => {
          if (ev.key === "Enter") {
            ev.preventDefault();
            commit();
          } else if (ev.key === "Escape") {
            ev.stopPropagation();
            settled = true;
            editingId = null;
            renderSidebar({ onNewBrief, onSelectProject, onRequestAuth, onStartTour });
          }
        });
        input.addEventListener("blur", commit);

        li.appendChild(input);
        listHost.appendChild(li);
        window.requestAnimationFrame(() => {
          input.focus();
          input.select();
        });
        continue;
      }

      const openBtn = el(
        "button",
        {
          type: "button",
          className: "sidebar-item-open",
          title: item.title,
          onClick: () => {
            if (window.innerWidth < 1200) setSidebarOpen(false);
            onSelectProject && onSelectProject(item);
          },
        },
        [
          el("span", { className: "sidebar-item-title", text: item.title || "Untitled brief" }),
          el("span", { className: "sidebar-item-meta tabular" }, [
            el("span", {
              className: `sidebar-score-dot sidebar-score-dot--${tone}`,
              "aria-hidden": "true",
            }),
            `${score}`,
            formatShortTime(item.savedAt) ? ` · ${formatShortTime(item.savedAt)}` : "",
          ]),
        ]
      );

      const renameBtn = el(
        "button",
        {
          type: "button",
          className: "sidebar-item-action",
          "aria-label": `Rename ${item.title}`,
          title: "Rename project",
          onClick: (ev) => {
            ev.stopPropagation();
            editingId = item.id;
            renderSidebar({ onNewBrief, onSelectProject, onRequestAuth, onStartTour });
          },
        },
        [icon("pencil", 13)]
      );

      const delBtn = el(
        "button",
        {
          type: "button",
          className: "sidebar-item-action sidebar-item-action--danger",
          "aria-label": `Delete ${item.title}`,
          title: "Delete project",
          onClick: async (ev) => {
            ev.stopPropagation();
            await deleteProject(item.id);
            renderSidebar({ onNewBrief, onSelectProject, onRequestAuth, onStartTour });
          },
        },
        [icon("trash", 13)]
      );

      li.appendChild(openBtn);
      li.appendChild(
        el("div", { className: "sidebar-item-actions" }, [renameBtn, delBtn])
      );
      listHost.appendChild(li);
    }
  }

  // Wire New Brief button once safely via dataset guard
  const newBtn = document.getElementById("btn-new-brief");
  if (newBtn && !newBtn.dataset.bound) {
    newBtn.dataset.bound = "1";
    newBtn.addEventListener("click", () => {
      if (window.innerWidth < 1200) setSidebarOpen(false);
      onNewBrief && onNewBrief();
    });
  }

  const tourBtn = document.getElementById("btn-replay-tour");
  if (tourBtn && !tourBtn.dataset.bound) {
    tourBtn.dataset.bound = "1";
    tourBtn.addEventListener("click", () => {
      if (window.innerWidth < 1200) setSidebarOpen(false);
      onStartTour && onStartTour();
    });
  }
}
