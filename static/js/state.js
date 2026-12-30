/**
 * BriefReady reactive state store, DOM/SVG helpers, and CSRF-aware API client.
 */

export const CATEGORIES = [
  { key: "Deliverables", label: "Deliverables" },
  { key: "Features", label: "Features" },
  { key: "Content_Assets", label: "Content & assets" },
  { key: "Timeline", label: "Timeline" },
  { key: "Constraints_Budget", label: "Constraints & budget" },
  { key: "Responsibilities_DoD", label: "Responsibilities & definition of done" },
];

export const BRIEF_FIELD_ORDER = [
  "project_goal",
  "target_audience",
  "deliverables",
  "key_features",
  "content_owner",
  "hosting_domain",
  "timeline",
  "budget",
  "revisions",
  "definition_of_done",
];

export const FIELD_LABELS = {
  project_goal: "Project goal",
  target_audience: "Target audience",
  deliverables: "Deliverables",
  key_features: "Key features",
  content_owner: "Content owner",
  hosting_domain: "Hosting & domain",
  timeline: "Timeline",
  budget: "Budget",
  revisions: "Revisions",
  definition_of_done: "Definition of done",
};

const STORAGE_THEME_KEY = "briefready_theme";

function readCsrfToken() {
  const meta = document.querySelector('meta[name="csrf-token"]');
  return meta ? meta.getAttribute("content") || "" : "";
}

export const state = {
  csrfToken: readCsrfToken(),
  config: {
    analysis_mode: "rule_fallback",
    llm_provider: null,
    max_text_length: 20000,
    default_vague_terms: [],
    google_enabled: false,
  },
  samples: [],
  view: "paste", // "paste" | "workspace"
  desktopTab: "review", // "review" | "brief" | "checklist" | "questions"
  mobileTab: "review", // "source" | "review" | "brief" | "checklist" | "questions"
  sourceText: "",
  replyText: "",
  replyOpen: false,
  animateScoreFrom: null,
  analysis: null, // response from POST /api/analyze
  filter: "all", // "all" | "Confirmed" | "Unclear" | "Missing"
  activeItemId: null, // hovered/focused item for SVG thread
  lockedItemId: null, // clicked item keeps thread visible until changed/cleared
  scoreBreakdownOpen: false,
  overrides: {}, // { [itemId]: "Confirmed_by_you" | "Unclear" | "Missing" }
  editedBrief: {}, // { [field]: string }
  checklist: [], // mutable copy of analysis.checklist with CRUD
  questions: [], // mutable copy of analysis.questions with selection
  questionTone: "casual", // "casual" | "formal"
  questionEdits: {}, // { [qId]: { casual?: string, formal?: string } }
  customVagueWords: [], // user-defined vague terms
  user: null, // null in Guest Mode; { id, email, name, auth_provider } when signed in
  cloudDrafts: [], // drafts fetched from /api/drafts for signed-in user
  sessionHistory: [], // guest current-tab history stored in sessionStorage
  currentProjectId: null, // currently open project/draft id in sidebar
  sidebarOpen: true, // desktop default expanded on >= 1200px
  loading: false,
  theme: "light",
};

const listeners = new Set();

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function notify(topic = "all") {
  for (const fn of listeners) {
    fn(topic, state);
  }
}

export function getEffectiveStatus(item) {
  return state.overrides[item.id] || item.status;
}

export function isDesktop() {
  return window.innerWidth >= 1024;
}

export function loadInitialTheme() {
  const saved = localStorage.getItem(STORAGE_THEME_KEY);
  if (saved === "light" || saved === "dark") {
    state.theme = saved;
  } else if (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches) {
    state.theme = "dark";
  } else {
    state.theme = "light";
  }
  applyTheme(state.theme);
}

export function applyTheme(theme) {
  state.theme = theme === "dark" ? "dark" : "light";
  if (state.theme === "dark") {
    document.documentElement.setAttribute("data-theme", "dark");
  } else {
    document.documentElement.removeAttribute("data-theme");
  }
  localStorage.setItem(STORAGE_THEME_KEY, state.theme);

  const btn = document.getElementById("btn-theme");
  const moon = document.getElementById("icon-moon");
  const sun = document.getElementById("icon-sun");
  if (btn && moon && sun) {
    const isDark = state.theme === "dark";
    btn.setAttribute("aria-label", isDark ? "Switch to light theme" : "Switch to dark theme");
    moon.classList.toggle("hidden", isDark);
    sun.classList.toggle("hidden", !isDark);
  }
}

export function toggleTheme() {
  applyTheme(state.theme === "dark" ? "light" : "dark");
  notify("theme");
}

export function showToast(message, durationMs = 2600) {
  const region = document.getElementById("toast-region");
  if (!region) return;
  const el = document.createElement("div");
  el.className = "toast";
  el.textContent = message;
  region.appendChild(el);
  window.setTimeout(() => {
    el.remove();
  }, durationMs);
}

/* --------------------------------------------------------------------------
   Safe DOM & Lucide SVG helpers (never uses innerHTML for untrusted text)
   -------------------------------------------------------------------------- */

const SVG_NS = "http://www.w3.org/2000/svg";

export function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "className") {
      node.className = v;
    } else if (k === "text") {
      node.textContent = v;
    } else if (k === "dataset" && typeof v === "object") {
      for (const [dk, dv] of Object.entries(v)) {
        if (dv !== null && dv !== undefined) node.dataset[dk] = String(dv);
      }
    } else if (k.startsWith("on") && typeof v === "function") {
      node.addEventListener(k.slice(2).toLowerCase(), v);
    } else {
      node.setAttribute(k, v === true ? "" : String(v));
    }
  }
  for (const child of Array.isArray(children) ? children : [children]) {
    if (child === null || child === undefined || child === false) continue;
    node.appendChild(typeof child === "string" ? document.createTextNode(child) : child);
  }
  return node;
}

const LUCIDE_PATHS = {
  check: [["circle", { cx: 12, cy: 12, r: 9 }], ["path", { d: "m9 12 2 2 4-4" }]],
  alert: [
    ["path", { d: "m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" }],
    ["path", { d: "M12 9v4" }],
    ["path", { d: "M12 17h.01" }],
  ],
  minus: [["circle", { cx: 12, cy: 12, r: 9 }], ["path", { d: "M8 12h8" }]],
  userCheck: [
    ["path", { d: "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" }],
    ["circle", { cx: 9, cy: 7, r: 4 }],
    ["polyline", { points: "16 11 18 13 22 9" }],
  ],
  x: [["path", { d: "M18 6 6 18" }], ["path", { d: "m6 6 12 12" }]],
  help: [
    ["circle", { cx: 12, cy: 12, r: 10 }],
    ["path", { d: "M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" }],
    ["path", { d: "M12 17h.01" }],
  ],
  rotate: [
    ["path", { d: "M3 12a9 9 0 1 0 3-6.7L3 8" }],
    ["path", { d: "M3 3v5h5" }],
  ],
  info: [
    ["circle", { cx: 12, cy: 12, r: 10 }],
    ["path", { d: "M12 16v-4" }],
    ["path", { d: "M12 8h.01" }],
  ],
  copy: [
    ["rect", { width: 14, height: 14, x: 8, y: 8, rx: 2, ry: 2 }],
    ["path", { d: "M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" }],
  ],
  download: [
    ["path", { d: "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" }],
    ["polyline", { points: "7 10 12 15 17 10" }],
    ["line", { x1: 12, x2: 12, y1: 15, y2: 3 }],
  ],
  printer: [
    ["polyline", { points: "6 9 6 2 18 2 18 9" }],
    ["path", { d: "M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" }],
    ["rect", { width: 12, height: 8, x: 6, y: 14 }],
  ],
  bookmark: [
    ["path", { d: "m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z" }],
  ],
  trash: [
    ["path", { d: "M3 6h18" }],
    ["path", { d: "M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" }],
    ["path", { d: "M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" }],
  ],
  plus: [
    ["path", { d: "M5 12h14" }],
    ["path", { d: "M12 5v14" }],
  ],
  message: [
    ["path", { d: "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" }],
  ],
  pencil: [
    ["path", { d: "M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" }],
  ],
  chevronDown: [
    ["path", { d: "m6 9 6 6 6-6" }],
  ],
  user: [
    ["path", { d: "M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" }],
    ["circle", { cx: 12, cy: 7, r: 4 }],
  ],
  logOut: [
    ["path", { d: "M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" }],
    ["polyline", { points: "16 17 21 12 16 7" }],
    ["line", { x1: 21, x2: 9, y1: 12, y2: 12 }],
  ],
  cloud: [
    ["path", { d: "M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z" }],
  ],
  panelLeft: [
    ["rect", { width: 18, height: 18, x: 3, y: 3, rx: 2 }],
    ["path", { d: "M9 3v18" }],
  ],
  compass: [
    ["circle", { cx: 12, cy: 12, r: 10 }],
    ["polygon", { points: "16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76" }],
  ],
};

export function icon(name, size = 14) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.75");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  for (const [tag, attrs] of LUCIDE_PATHS[name] || []) {
    const child = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      child.setAttribute(k, String(v));
    }
    svg.appendChild(child);
  }
  return svg;
}

export function createStatusBadge(effectiveStatus) {
  if (effectiveStatus === "Confirmed_by_you") {
    return el("span", { className: "status-badge status-badge--human" }, [
      icon("userCheck", 13),
      "Confirmed by you",
    ]);
  }
  if (effectiveStatus === "Confirmed") {
    return el("span", { className: "status-badge status-badge--confirmed" }, [
      icon("check", 13),
      "Confirmed",
    ]);
  }
  if (effectiveStatus === "Unclear") {
    return el("span", { className: "status-badge status-badge--unclear" }, [
      icon("alert", 13),
      "Unclear",
    ]);
  }
  return el("span", { className: "status-badge status-badge--missing" }, [
    icon("minus", 13),
    "Missing",
  ]);
}

/* --------------------------------------------------------------------------
   API Client
   -------------------------------------------------------------------------- */

export async function apiGet(path) {
  const resp = await fetch(path, {
    credentials: "same-origin",
    headers: { Accept: "application/json" },
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data.error || `Request failed (${resp.status})`);
  }
  return data;
}

export async function apiPost(path, body) {
  const resp = await fetch(path, {
    method: "POST",
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      "X-CSRF-Token": state.csrfToken,
    },
    body: JSON.stringify(body),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    const err = new Error(data.error || `Request failed (${resp.status})`);
    err.status = resp.status;
    throw err;
  }
  return data;
}

export async function apiPut(path, body) {
  const resp = await fetch(path, {
    method: "PUT",
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      "X-CSRF-Token": state.csrfToken,
    },
    body: JSON.stringify(body),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    const err = new Error(data.error || `Request failed (${resp.status})`);
    err.status = resp.status;
    throw err;
  }
  return data;
}

export async function apiDelete(path) {
  const resp = await fetch(path, {
    method: "DELETE",
    credentials: "same-origin",
    headers: {
      Accept: "application/json",
      "X-CSRF-Token": state.csrfToken,
    },
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    const err = new Error(data.error || `Request failed (${resp.status})`);
    err.status = resp.status;
    throw err;
  }
  return data;
}

export async function apiPatch(path, body) {
  const resp = await fetch(path, {
    method: "PATCH",
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      "X-CSRF-Token": state.csrfToken,
    },
    body: JSON.stringify(body),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    const err = new Error(data.error || `Request failed (${resp.status})`);
    err.status = resp.status;
    throw err;
  }
  return data;
}
