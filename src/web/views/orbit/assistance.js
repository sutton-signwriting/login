const selected = document.querySelector("[data-selected]");
if (selected) {
  const form = selected.closest("form");
  function countNames() {
    const fields = new FormData(form);
    const names = fields.get("names").split(/\r?\n/).filter(name => name.trim());
    const count = new Set([...fields.getAll("chosen"), ...names]).size;
    selected.textContent = selected.dataset.selected + " " + count;
  }
  form.addEventListener("input", countNames);
  window.addEventListener("pageshow", countNames);
  selected.hidden = false;
  countNames();
}
