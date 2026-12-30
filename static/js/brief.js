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
