import { assistanceNames } from "../assistance-names.js";

const selected = document.querySelector("[data-selected]");
if (selected) {
  const form = selected.closest("form");
  function countNames() {
    const fields = new FormData(form);
    const count = assistanceNames(fields.getAll("chosen"), fields.get("names")).size;
    selected.textContent = selected.dataset.selected + " " + count;
  }
  form.addEventListener("input", countNames);
  window.addEventListener("pageshow", countNames);
  selected.hidden = false;
  countNames();
}
