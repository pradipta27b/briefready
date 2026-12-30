/**
 * Editable Project Brief panel (Newsreader document).
 * Human edits are marked "Edited by you" and preserved unless explicitly reverted.
 */

import {
  state,
  BRIEF_FIELD_ORDER,
  el,
  icon,
  createStatusBadge,
  showToast,
} from "./state.js";

function autoGrow(textarea) {
  textarea.style.height = "auto";
  textarea.style.height = `${Math.max(44, textarea.scrollHeight)}px`;
}

export function renderBriefPanel() {
  const panel = document.getElementById("panel-brief");
  if (!panel || !state.analysis) return;
  panel.textContent = "";

  const editedKeys = Object.keys(state.editedBrief);

  const toolbar = el("div", { className: "brief-toolbar" }, [
    el("span", {
      className: "muted-note",
      text: editedKeys.length > 0
        ? `${editedKeys.length} field${editedKeys.length === 1 ? "" : "s"} edited by you`
        : "Click any field to edit. Unresolved fields stay To be confirmed.",
    }),
    editedKeys.length > 0
      ? el("button", {
          type: "button",
          className: "btn-ghost",
          onClick: () => {
            if (!window.confirm("Revert all your manual edits back to the source-grounded brief?")) return;
            state.editedBrief = {};
            renderBriefPanel();
            showToast("Reverted brief to source quotes");
          },
        }, [icon("rotate", 13), "Revert all"])
      : null,
  ]);

  const summaryBox = el("div", { className: "brief-summary" }, [
    el("p", { className: "sheet-reason", text: state.analysis.summary }),
  ]);

  const humanOverriddenLabels = state.analysis.items
    .filter((i) => state.overrides[i.id])
    .map((i) => i.label);
  const editedLabels = editedKeys.map(
    (k) => (state.analysis.brief_fields[k] && state.analysis.brief_fields[k].label) || k
  );
  if (humanOverriddenLabels.length > 0 || editedLabels.length > 0) {
    const notes = [];
    if (editedLabels.length > 0) notes.push(`Edited by you: ${editedLabels.join(", ")}`);
    if (humanOverriddenLabels.length > 0) notes.push(`Status overridden by you: ${humanOverriddenLabels.join(", ")}`);
    summaryBox.appendChild(el("p", { className: "brief-summary-edits", text: `${notes.join(" · ")}.` }));
  }

  const doc = el("div", { className: "brief-doc" });

  for (const fieldKey of BRIEF_FIELD_ORDER) {
    const bf = state.analysis.brief_fields[fieldKey];
    if (!bf) continue;

    const isEdited = Object.prototype.hasOwnProperty.call(state.editedBrief, fieldKey);
    const currentValue = isEdited ? state.editedBrief[fieldKey] : bf.value;
    const isMissingValue = !isEdited && bf.status === "Missing";

    const row = el("article", { className: "brief-field" });

    const titleWrap = el("div", { className: "brief-field-title-wrap" }, [
      el("label", {
        className: "brief-field-label",
        for: `brief-field-${fieldKey}`,
        text: bf.label,
      }),
      createStatusBadge(isEdited ? "Confirmed_by_you" : bf.status),
      isEdited ? el("span", { className: "edited-pill", text: "Edited by you" }) : null,
    ]);

    const revertBtn = isEdited
      ? el("button", {
          type: "button",
          className: "btn-ghost",
          onClick: () => {
            delete state.editedBrief[fieldKey];
            renderBriefPanel();
            showToast(`Reverted ${bf.label} to source`);
          },
        }, [icon("rotate", 12), "Revert"])
      : null;

    const head = el("div", { className: "brief-field-head" }, [titleWrap, revertBtn]);

    const input = el("textarea", {
      id: `brief-field-${fieldKey}`,
      name: `brief-field-${fieldKey}`,
      className: `brief-value-input${isMissingValue ? " is-missing" : ""}`,
      rows: "1",
      spellcheck: "true",
    });
    input.value = currentValue;

    input.addEventListener("input", () => {
      autoGrow(input);
      if (input.value === bf.value) {
        delete state.editedBrief[fieldKey];
      } else {
        state.editedBrief[fieldKey] = input.value;
      }
      input.classList.toggle("is-missing", !state.editedBrief[fieldKey] && bf.status === "Missing");
    });

    input.addEventListener("blur", () => {
      // Update badge state cleanly on blur without fighting typing cursor
      const nowEdited = Object.prototype.hasOwnProperty.call(state.editedBrief, fieldKey);
      if (nowEdited !== isEdited) {
        renderBriefPanel();
      }
    });

    row.appendChild(head);
    row.appendChild(input);

    if (bf.quotes && bf.quotes.length > 0 && !isEdited) {
      row.appendChild(
        el("p", {
          className: "brief-source-note",
          text: `Grounded in ${bf.quotes.length} client quote${bf.quotes.length === 1 ? "" : "s"}.`,
        })
      );
    } else if (!bf.quotes?.length && !isEdited) {
      row.appendChild(
        el("p", {
          className: "brief-source-note",
          text: "No quote found in the client message.",
        })
      );
    }

    doc.appendChild(row);
    window.requestAnimationFrame(() => autoGrow(input));
  }

  panel.appendChild(toolbar);
  panel.appendChild(summaryBox);
  panel.appendChild(doc);
}

function syncChecklistTabCount() {
  const badge = document.querySelector("#tab-checklist .ws-tab-count");
  if (badge) badge.textContent = String(state.checklist.length);
}

/* --------------------------------------------------------------------------
   Deliverables Checklist CRUD (Confirmed vs To be confirmed)
   -------------------------------------------------------------------------- */

export function renderChecklistPanel() {
  const panel = document.getElementById("panel-checklist");
  if (!panel || !state.analysis) return;
  panel.textContent = "";
  syncChecklistTabCount();

  const total = state.checklist.length;
  const doneCount = state.checklist.filter((c) => c.checked).length;

  const toolbar = el("div", { className: "checklist-toolbar" }, [
    el("span", {
      className: "muted-note tabular",
      text: `${doneCount} of ${total} checked · Confirmed and To be confirmed are kept separate.`,
    }),
  ]);

  // Add new checklist item form
  const addInput = el("input", {
    type: "text",
    id: "checklist-new-text",
    name: "checklist-new-text",
    className: "text-input",
    placeholder: "Add a checklist item…",
    maxlength: "200",
    "aria-label": "New checklist item",
  });

  const addSection = el("select", {
    id: "checklist-new-section",
    name: "checklist-new-section",
    className: "override-select checklist-section-select",
    "aria-label": "Checklist section",
  }, [
    el("option", { value: "To be confirmed", text: "To be confirmed" }),
    el("option", { value: "Confirmed", text: "Confirmed" }),
  ]);

  const addForm = el("form", {
    className: "checklist-add-form",
    onSubmit: (ev) => {
      ev.preventDefault();
      const text = addInput.value.trim();
      if (!text) return;
      state.checklist.push({
        id: `c_user_${Date.now()}`,
        text,
        section: addSection.value,
        field: null,
        checked: false,
        item_ids: [],
        addedByUser: true,
      });
      addInput.value = "";
      renderChecklistPanel();
      syncChecklistTabCount();
      showToast("Added checklist item");
    },
  }, [
    addInput,
    addSection,
    el("button", { type: "submit", className: "btn-secondary" }, [icon("plus", 14), "Add"]),
  ]);

  panel.appendChild(toolbar);
  panel.appendChild(addForm);

  const sections = [
    { key: "Confirmed", label: "Confirmed", empty: "No confirmed items yet." },
    { key: "To be confirmed", label: "To be confirmed", empty: "Nothing left to confirm." },
  ];

  for (const sec of sections) {
    const items = state.checklist.filter((c) =>
      sec.key === "Confirmed" ? c.section === "Confirmed" : c.section !== "Confirmed"
    );

    const group = el("section", { className: "category-group" });
    group.appendChild(
      el("h3", { className: "category-heading" }, [
        el("span", { text: sec.label }),
        el("span", { className: "tabular", text: String(items.length) }),
      ])
    );

    if (items.length === 0) {
      group.appendChild(el("div", { className: "empty-state", text: sec.empty }));
      panel.appendChild(group);
      continue;
    }

    const ul = el("ul", { className: "checklist-list" });
    for (const item of items) {
      const li = el("li", {
        className: `checklist-item${item.checked ? " is-checked" : ""}`,
      });

      const cb = el("input", {
        type: "checkbox",
        id: `chk-${item.id}`,
        name: `chk-${item.id}`,
        className: "checklist-checkbox",
        "aria-label": `Mark "${item.text}" done`,
      });
      cb.checked = Boolean(item.checked);
      cb.addEventListener("change", () => {
        item.checked = cb.checked;
        renderChecklistPanel();
      });

      const textInput = el("textarea", {
        id: `chk-text-${item.id}`,
        name: `chk-text-${item.id}`,
        className: "checklist-text-input",
        rows: "1",
        "aria-label": "Edit checklist item",
        maxlength: "240",
      });
      textInput.value = item.text;
      textInput.addEventListener("input", () => {
        textInput.style.height = "auto";
        textInput.style.height = `${Math.max(32, textInput.scrollHeight)}px`;
      });
      textInput.addEventListener("change", () => {
        const cleaned = textInput.value.replace(/\s+/g, " ").trim();
        if (!cleaned) {
          textInput.value = item.text;
          textInput.style.height = "auto";
          textInput.style.height = `${Math.max(32, textInput.scrollHeight)}px`;
          return;
        }
        item.text = cleaned;
        textInput.value = cleaned;
        cb.setAttribute("aria-label", `Mark "${item.text}" done`);
        deleteBtn.setAttribute("aria-label", `Delete checklist item ${item.text}`);
        showToast("Updated checklist item");
      });

      const deleteBtn = el("button", {
        type: "button",
        className: "btn-ghost checklist-del-btn",
        "aria-label": `Delete checklist item ${item.text}`,
        onClick: () => {
          state.checklist = state.checklist.filter((c) => c.id !== item.id);
          renderChecklistPanel();
          syncChecklistTabCount();
          showToast("Deleted checklist item");
        },
      }, [icon("trash", 14)]);

      li.appendChild(cb);
      li.appendChild(textInput);
      li.appendChild(el("div", { className: "checklist-actions" }, [deleteBtn]));
      ul.appendChild(li);
      window.requestAnimationFrame(() => {
        textInput.style.height = "auto";
        textInput.style.height = `${Math.max(32, textInput.scrollHeight)}px`;
      });
    }

    group.appendChild(ul);
    panel.appendChild(group);
  }
}
