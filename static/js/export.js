/**
 * Export menu (copy brief/checklist/questions, download .md, Print/PDF),
 * guest localStorage drafts drawer, and custom vague-word Dictionary drawer.
 */

import {
  state,
  BRIEF_FIELD_ORDER,
  el,
  icon,
  showToast,
} from "./state.js";
import { buildQuestionsMessage } from "./questions.js";

const DRAFTS_KEY = "briefready_guest_drafts";
const DICT_KEY = "briefready_custom_vague_words";
const MAX_GUEST_DRAFTS = 25;

let lastFocusedBeforeDrawer = null;

/* --------------------------------------------------------------------------
   Clipboard & Markdown Export Builders
   -------------------------------------------------------------------------- */

async function writeClipboard(text, label) {
  try {
    await navigator.clipboard.writeText(text);
    showToast(`Copied ${label}`);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.className = "sr-only";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
    showToast(`Copied ${label}`);
  }
}

export function buildBriefMarkdown() {
  if (!state.analysis) return "";
  const stats = state.analysis.verification_stats;
  const lines = [
    "# Project Brief",
    "",
    `- **Readiness score:** ${stats.readiness_score}/100 (${stats.readiness_label})`,
    `- **Summary:** ${state.analysis.summary}`,
    `- **Analysis mode:** ${stats.mode === "hybrid_llm" ? "Hybrid AI + verification guard" : "Rule engine (local)"}`,
    "",
  ];

  for (const fieldKey of BRIEF_FIELD_ORDER) {
    const bf = state.analysis.brief_fields[fieldKey];
    if (!bf) continue;
    const isEdited = Object.prototype.hasOwnProperty.call(state.editedBrief, fieldKey);
    const val = isEdited ? state.editedBrief[fieldKey] : bf.value;
    const tag = isEdited ? "Edited by you" : bf.status;
    lines.push(`## ${bf.label} (${tag})`);
    lines.push(val || "To be confirmed");
    lines.push("");
  }
  return lines.join("\n").trim() + "\n";
}

export function buildChecklistMarkdown() {
  if (!state.analysis) return "";
  const confirmed = state.checklist.filter((c) => c.section === "Confirmed");
  const tbc = state.checklist.filter((c) => c.section !== "Confirmed");

  const lines = ["# Deliverables Checklist", ""];
  lines.push("## Confirmed");
  if (confirmed.length === 0) {
    lines.push("_None yet._");
  } else {
    for (const c of confirmed) {
      lines.push(`- [${c.checked ? "x" : " "}] ${c.text}`);
    }
  }
  lines.push("");
  lines.push("## To be confirmed");
  if (tbc.length === 0) {
    lines.push("_Everything is confirmed._");
  } else {
    for (const c of tbc) {
      lines.push(`- [${c.checked ? "x" : " "}] ${c.text}`);
    }
  }
  return lines.join("\n").trim() + "\n";
}

export function buildFullMarkdown() {
  if (!state.analysis) return "";
  const sections = [
    buildBriefMarkdown().trim(),
    "",
    "---",
    "",
    buildChecklistMarkdown().trim(),
  ];
  const qMsg = buildQuestionsMessage();
  if (qMsg) {
    sections.push("", "---", "", `# Clarification Questions (${state.questionTone})`, "", qMsg);
  }
  sections.push(
    "",
    "---",
    "",
    "## Original client message",
    "",
    ...state.sourceText.split(/\r?\n/).map((line) => `> ${line}`)
  );
  return sections.join("\n").trim() + "\n";
}

export function copyBrief() {
  if (!state.analysis) return;
  writeClipboard(buildBriefMarkdown(), "project brief");
}

export function copyChecklist() {
  if (!state.analysis) return;
  writeClipboard(buildChecklistMarkdown(), "checklist");
}

export function copyQuestions() {
  const msg = buildQuestionsMessage();
  if (!msg) {
    showToast("No selected questions to copy");
    return;
  }
  writeClipboard(msg, "questions");
}

export function downloadMarkdown() {
  if (!state.analysis) return;
  const content = buildFullMarkdown();
  const blob = new Blob([content], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "briefready-project-brief.md";
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  showToast("Downloaded briefready-project-brief.md");
}

export function printPdf() {
  if (!state.analysis) return;
  window.print();
}

/* --------------------------------------------------------------------------
   Guest Drafts (localStorage — zero server storage for guests)
   -------------------------------------------------------------------------- */

export function loadGuestDrafts() {
  try {
    const raw = localStorage.getItem(DRAFTS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeGuestDrafts(drafts) {
  try {
    localStorage.setItem(DRAFTS_KEY, JSON.stringify(drafts.slice(0, MAX_GUEST_DRAFTS)));
  } catch {
    showToast("Could not save draft — browser storage is full");
  }
}

export function saveGuestDraft() {
  if (!state.analysis || !state.sourceText.trim()) {
    showToast("Analyze a message before saving a draft");
    return;
  }
  const drafts = loadGuestDrafts();
  const firstLine = state.sourceText.trim().split(/\r?\n/)[0].slice(0, 64);
  const draft = {
    id: `draft_${Date.now()}`,
    title: firstLine || "Untitled draft",
    savedAt: new Date().toISOString(),
    score: state.analysis.verification_stats.readiness_score,
    readinessLabel: state.analysis.verification_stats.readiness_label,
    sourceText: state.sourceText,
    analysis: state.analysis,
    overrides: { ...state.overrides },
    editedBrief: { ...state.editedBrief },
    checklist: state.checklist.map((c) => ({ ...c })),
    questionTone: state.questionTone,
    questionEdits: JSON.parse(JSON.stringify(state.questionEdits)),
    questions: state.questions.map((q) => ({ ...q })),
  };
  drafts.unshift(draft);
  writeGuestDrafts(drafts);
  showToast("Draft saved locally");
}

export function deleteGuestDraft(id) {
  const drafts = loadGuestDrafts().filter((d) => d.id !== id);
  writeGuestDrafts(drafts);
  showToast("Draft deleted");
}

/* --------------------------------------------------------------------------
   Custom Vague Words Dictionary (localStorage for guests)
   -------------------------------------------------------------------------- */

export function loadCustomVagueWords() {
  try {
    const raw = localStorage.getItem(DICT_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.filter((w) => typeof w === "string" && w.trim()).slice(0, 100)
      : [];
  } catch {
    return [];
  }
}

export function saveCustomVagueWords(words) {
  const cleaned = [];
  const seen = new Set();
  for (const raw of words) {
    const w = String(raw || "").replace(/\s+/g, " ").trim();
    if (!w) continue;
    const key = w.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    cleaned.push(w);
  }
  state.customVagueWords = cleaned;
  try {
    localStorage.setItem(DICT_KEY, JSON.stringify(cleaned));
  } catch {
    // Ignore storage errors silently
  }
}

/* --------------------------------------------------------------------------
   Export Dropdown Popover
   -------------------------------------------------------------------------- */

export function closeExportMenu() {
  const menu = document.getElementById("export-menu");
  const btn = document.getElementById("btn-export");
  if (menu) menu.classList.add("hidden");
  if (btn) btn.setAttribute("aria-expanded", "false");
}

export function toggleExportMenu() {
  const menu = document.getElementById("export-menu");
  const btn = document.getElementById("btn-export");
  if (!menu || !btn) return;
  const open = menu.classList.contains("hidden");
  if (!open) {
    closeExportMenu();
    return;
  }

  menu.textContent = "";
  const actions = [
    { label: "Copy brief", icon: "copy", run: copyBrief },
    { label: "Copy checklist", icon: "check", run: copyChecklist },
    { label: "Copy questions", icon: "message", run: copyQuestions },
    { label: "Download .md", icon: "download", run: downloadMarkdown },
    { label: "Print / Save PDF", icon: "printer", run: printPdf },
    { label: "Save draft", icon: "bookmark", run: saveGuestDraft },
  ];

  for (const a of actions) {
    menu.appendChild(
      el("button", {
        type: "button",
        role: "menuitem",
        className: "export-menu-item",
        onClick: () => {
          closeExportMenu();
          a.run();
        },
      }, [icon(a.icon, 15), el("span", { text: a.label })])
    );
  }

  menu.classList.remove("hidden");
  btn.setAttribute("aria-expanded", "true");
  const first = menu.querySelector("button");
  if (first) first.focus();
}

/* --------------------------------------------------------------------------
   Drafts & Dictionary Slide-Over Drawers
   -------------------------------------------------------------------------- */

export function closeDrawers() {
  ["drafts-drawer-backdrop", "dict-drawer-backdrop"].forEach((id) => {
    const node = document.getElementById(id);
    if (node) node.classList.add("hidden");
  });
  if (lastFocusedBeforeDrawer && typeof lastFocusedBeforeDrawer.focus === "function") {
    lastFocusedBeforeDrawer.focus();
  }
  lastFocusedBeforeDrawer = null;
}

export function isAnyDrawerOpen() {
  return ["drafts-drawer-backdrop", "dict-drawer-backdrop"].some((id) => {
    const node = document.getElementById(id);
    return node && !node.classList.contains("hidden");
  });
}

export function openDraftsDrawer(onLoadDraft) {
  const backdrop = document.getElementById("drafts-drawer-backdrop");
  const body = document.getElementById("drafts-drawer-body");
  if (!backdrop || !body) return;

  lastFocusedBeforeDrawer = document.activeElement;
  renderDraftsBody(body, onLoadDraft);
  backdrop.classList.remove("hidden");
  const closeBtn = document.getElementById("drafts-drawer-close");
  if (closeBtn) closeBtn.focus();
}

function renderDraftsBody(body, onLoadDraft) {
  body.textContent = "";
  const drafts = loadGuestDrafts();

  if (state.analysis) {
    body.appendChild(
      el("button", {
        type: "button",
        className: "btn-primary drawer-full-btn",
        onClick: () => {
          saveGuestDraft();
          renderDraftsBody(body, onLoadDraft);
        },
      }, [icon("bookmark", 15), "Save current draft"])
    );
  }

  body.appendChild(
    el("p", {
      className: "muted-note drawer-note",
      text: "Guest drafts are stored only in this browser (localStorage). Nothing is sent to the server.",
    })
  );

  if (drafts.length === 0) {
    body.appendChild(
      el("div", {
        className: "empty-state",
        text: "No saved drafts yet. Analyze a message and click Save draft.",
      })
    );
    return;
  }

  const list = el("ul", { className: "drafts-list" });
  for (const d of drafts) {
    const dt = new Date(d.savedAt);
    const stamp = Number.isNaN(dt.getTime())
      ? ""
      : dt.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

    list.appendChild(
      el("li", { className: "draft-row" }, [
        el("button", {
          type: "button",
          className: "draft-open-btn",
          onClick: () => {
            closeDrawers();
            onLoadDraft(d);
          },
        }, [
          el("span", { className: "draft-title", text: d.title }),
          el("span", {
            className: "muted-note tabular",
            text: `${d.score} · ${d.readinessLabel}${stamp ? ` · ${stamp}` : ""}`,
          }),
        ]),
        el("button", {
          type: "button",
          className: "btn-ghost draft-del-btn",
          "aria-label": `Delete draft ${d.title}`,
          onClick: () => {
            deleteGuestDraft(d.id);
            renderDraftsBody(body, onLoadDraft);
          },
        }, [icon("trash", 14)]),
      ])
    );
  }

  body.appendChild(list);
}

export function openDictionaryDrawer(onReanalyze) {
  const backdrop = document.getElementById("dict-drawer-backdrop");
  const body = document.getElementById("dict-drawer-body");
  if (!backdrop || !body) return;

  lastFocusedBeforeDrawer = document.activeElement;
  renderDictionaryBody(body, onReanalyze);
  backdrop.classList.remove("hidden");
  const input = document.getElementById("dict-word-input");
  if (input) input.focus();
}

function renderDictionaryBody(body, onReanalyze) {
  body.textContent = "";

  body.appendChild(
    el("p", {
      className: "muted-note drawer-note",
      text: "Flagged vague terms force matching items to Unclear on word boundaries (so “fast” never triggers “breakfast”).",
    })
  );

  // Add custom word form
  const input = el("input", {
    type: "text",
    id: "dict-word-input",
    name: "dict-word-input",
    className: "text-input",
    placeholder: "Add a vague word (e.g. bespoke, polished)",
    maxlength: "60",
    "aria-label": "Custom vague word",
  });

  const addForm = el("form", {
    className: "dict-add-form",
    onSubmit: (ev) => {
      ev.preventDefault();
      const word = input.value.replace(/\s+/g, " ").trim();
      if (!word) return;
      saveCustomVagueWords([...state.customVagueWords, word]);
      input.value = "";
      showToast(`Added “${word}” to dictionary`);
      renderDictionaryBody(body, onReanalyze);
    },
  }, [
    input,
    el("button", { type: "submit", className: "btn-secondary" }, ["Add"]),
  ]);

  body.appendChild(addForm);

  // Custom words section
  const customSection = el("section", { className: "dict-section" }, [
    el("h3", { className: "dict-heading" }, [
      el("span", { text: "Your custom words" }),
      el("span", { className: "tabular", text: String(state.customVagueWords.length) }),
    ]),
  ]);

  if (state.customVagueWords.length === 0) {
    customSection.appendChild(
      el("p", { className: "muted-note", text: "No custom words added yet." })
    );
  } else {
    const chips = el("div", { className: "chip-list" });
    for (const word of state.customVagueWords) {
      chips.appendChild(
        el("span", { className: "term-chip term-chip--custom" }, [
          el("span", { text: word }),
          el("button", {
            type: "button",
            className: "chip-remove",
            "aria-label": `Remove custom vague word ${word}`,
            onClick: () => {
              saveCustomVagueWords(state.customVagueWords.filter((w) => w !== word));
              showToast(`Removed “${word}”`);
              renderDictionaryBody(body, onReanalyze);
            },
          }, [icon("x", 12)]),
        ])
      );
    }
    customSection.appendChild(chips);
  }
  body.appendChild(customSection);

  // Default words section (read-only)
  const defaultTerms = state.config.default_vague_terms || [];
  const defaultSection = el("section", { className: "dict-section" }, [
    el("h3", { className: "dict-heading" }, [
      el("span", { text: "Built-in vague terms" }),
      el("span", { className: "tabular", text: String(defaultTerms.length) }),
    ]),
    el(
      "div",
      { className: "chip-list" },
      defaultTerms.map((term) => el("span", { className: "term-chip", text: term }))
    ),
  ]);
  body.appendChild(defaultSection);

  if (state.analysis) {
    body.appendChild(
      el("div", { className: "dict-footer" }, [
        el("button", {
          type: "button",
          className: "btn-primary drawer-full-btn",
          onClick: async () => {
            closeDrawers();
            await onReanalyze();
          },
        }, [icon("rotate", 15), "Re-analyze with dictionary"]),
      ])
    );
  }
}
