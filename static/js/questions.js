/**
 * Prioritized client clarification questions panel.
 * Supports selection, inline editing, instant Casual/Formal toggle,
 * and a live ready-to-send message preview.
 */

import { state, el, icon, showToast } from "./state.js";

function getQuestionText(q) {
  const tone = state.questionTone; // "casual" | "formal"
  const custom = state.questionEdits[q.id] && state.questionEdits[q.id][tone];
  if (typeof custom === "string") return custom;
  return q[tone] || q.casual || "";
}

export function buildQuestionsMessage() {
  if (!state.analysis) return "";
  const selected = state.questions.filter((q) => q.selected);
  if (selected.length === 0) return "";

  const isFormal = state.questionTone === "formal";
  const greeting = isFormal
    ? "Hi,\n\nThank you for sharing the project details. To make sure our scope, timeline, and estimate are accurate, could you please clarify a few items?"
    : "Hey! Thanks for sending this over — just a few quick questions so I can scope this accurately without guessing:";

  const lines = selected.map((q, idx) => `${idx + 1}. ${getQuestionText(q).trim()}`);

  const closing = isFormal
    ? "Once we have these details confirmed, I will share an updated scope and timeline.\n\nBest regards,"
    : "Once I have those, I'll send over a clear scope and estimate!";

  return `${greeting}\n\n${lines.join("\n")}\n\n${closing}`;
}

async function copyText(text, label) {
  if (!text) {
    showToast("Select at least one question first");
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
    showToast(`Copied ${label}`);
  } catch {
    // Fallback for restricted clipboard environments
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

export function renderQuestionsPanel() {
  const panel = document.getElementById("panel-questions");
  if (!panel || !state.analysis) return;
  panel.textContent = "";

  const questions = state.questions;

  if (questions.length === 0) {
    panel.appendChild(
      el("div", { className: "empty-state" }, [
        el("p", {
          className: "empty-state-title",
          text: "No clarification questions needed",
        }),
        el("p", {
          className: "muted-note",
          text: "Every brief field has a verified quote from the client message.",
        }),
      ])
    );
    return;
  }

  const selectedCount = questions.filter((q) => q.selected).length;

  // Toolbar: Casual/Formal instant toggle + Select all/none
  const toneGroup = el("div", { className: "segmented", role: "group", "aria-label": "Question tone" }, [
    el("button", {
      type: "button",
      className: `segmented-btn${state.questionTone === "casual" ? " is-active" : ""}`,
      "aria-pressed": state.questionTone === "casual" ? "true" : "false",
      onClick: () => {
        if (state.questionTone === "casual") return;
        state.questionTone = "casual";
        renderQuestionsPanel();
      },
    }, ["Casual"]),
    el("button", {
      type: "button",
      className: `segmented-btn${state.questionTone === "formal" ? " is-active" : ""}`,
      "aria-pressed": state.questionTone === "formal" ? "true" : "false",
      onClick: () => {
        if (state.questionTone === "formal") return;
        state.questionTone = "formal";
        renderQuestionsPanel();
      },
    }, ["Formal"]),
  ]);

  const toggleAllBtn = el("button", {
    type: "button",
    className: "btn-ghost",
    onClick: () => {
      const next = selectedCount < questions.length;
      for (const q of questions) q.selected = next;
      renderQuestionsPanel();
    },
  }, [selectedCount < questions.length ? "Select all" : "Deselect all"]);

  const toolbar = el("div", { className: "questions-toolbar" }, [
    toneGroup,
    el("div", { className: "questions-meta-actions" }, [
      el("span", {
        className: "muted-note tabular",
        text: `${selectedCount} of ${questions.length} selected`,
      }),
      toggleAllBtn,
    ]),
  ]);

  panel.appendChild(toolbar);

  // Live preview box (updated synchronously on toggle/select/edit)
  const previewTextarea = el("textarea", {
    id: "questions-preview-text",
    name: "questions-preview-text",
    className: "questions-preview-box",
    rows: "6",
    readonly: true,
    "aria-label": "Live client message preview",
  });

  function syncPreview() {
    const msg = buildQuestionsMessage();
    previewTextarea.value = msg || "Select one or more questions below to preview your message.";
    previewTextarea.style.height = "auto";
    previewTextarea.style.height = `${Math.max(112, previewTextarea.scrollHeight)}px`;
    const copyBtn = panel.querySelector("#btn-copy-questions-preview");
    if (copyBtn) copyBtn.disabled = !msg;
  }

  // Question list grouped by priority
  const list = el("ul", { className: "questions-list" });
  for (const q of questions) {
    const pSlug = q.priority.toLowerCase();
    const row = el("li", { className: `question-row${q.selected ? "" : " is-deselected"}` });

    const checkbox = el("input", {
      type: "checkbox",
      id: `q-select-${q.id}`,
      name: `q-select-${q.id}`,
      className: "question-check",
      "aria-label": `Include question about ${q.field_label}`,
    });
    checkbox.checked = Boolean(q.selected);
    checkbox.addEventListener("change", () => {
      q.selected = checkbox.checked;
      renderQuestionsPanel();
    });

    const input = el("textarea", {
      id: `q-text-${q.id}`,
      name: `q-text-${q.id}`,
      className: "question-text-input",
      rows: "1",
      "aria-label": `Question text for ${q.field_label}`,
    });
    input.value = getQuestionText(q);
    input.addEventListener("input", () => {
      input.style.height = "auto";
      input.style.height = `${Math.max(40, input.scrollHeight)}px`;
      if (!state.questionEdits[q.id]) state.questionEdits[q.id] = {};
      if (input.value === q[state.questionTone]) {
        delete state.questionEdits[q.id][state.questionTone];
      } else {
        state.questionEdits[q.id][state.questionTone] = input.value;
      }
      syncPreview();
    });

    const header = el("div", { className: "question-head" }, [
      el("span", { className: `priority-badge priority-badge--${pSlug}`, text: `${q.priority} priority` }),
      el("span", { className: "question-field-name", text: q.field_label }),
      q.quoted_term
        ? el("span", { className: "question-quoted-chip", text: `Quotes “${q.quoted_term}”` })
        : null,
    ]);

    const body = el("div", { className: "question-body" }, [
      header,
      input,
      el("p", { className: "question-why", text: `Why it matters: ${q.why_it_matters}` }),
    ]);

    row.appendChild(checkbox);
    row.appendChild(body);
    list.appendChild(row);
    window.requestAnimationFrame(() => {
      input.style.height = "auto";
      input.style.height = `${Math.max(40, input.scrollHeight)}px`;
    });
  }

  // Preview card placed cleanly below the toolbar
  const previewCard = el("div", { className: "questions-preview-card" }, [
    el("div", { className: "questions-preview-head" }, [
      el("label", {
        className: "questions-preview-title",
        for: "questions-preview-text",
        text: `Live message preview (${state.questionTone === "formal" ? "Formal" : "Casual"})`,
      }),
      el("div", { className: "questions-preview-actions" }, [
        el("button", {
          type: "button",
          id: "btn-copy-questions-preview",
          className: "btn-secondary",
          onClick: () => copyText(buildQuestionsMessage(), "questions message"),
        }, [icon("copy", 14), "Copy message"]),
      ]),
    ]),
    previewTextarea,
  ]);

  panel.appendChild(previewCard);
  panel.appendChild(list);
  window.requestAnimationFrame(syncPreview);
}
