const group = document.querySelector("#sign-languages");
const add = group.querySelector("button");
const rows = () => [...group.querySelectorAll("select")];

function refresh() {
  const selects = rows();
  const chosen = selects.map(select => select.value);
  for (const [index, select] of selects.entries()) {
    select.closest("label").querySelector("span").textContent = index + 1;
    select.options[0].textContent = selects.length === 1 ? group.dataset.empty : group.dataset.remove;
    for (const option of select.options) {
      option.disabled = !!option.value && !option.selected && chosen.includes(option.value);
    }
  }
  add.hidden = chosen.includes("") || selects.length >= selects[0].options.length - 1;
}

add.addEventListener("click", event => {
  event.preventDefault();
  const row = group.querySelector("label").cloneNode(true);
  const select = row.querySelector("select");
  select.value = "";
  add.before(row);
  refresh();
  select.focus();
});

group.addEventListener("change", event => {
  const selects = rows();
  const index = selects.indexOf(event.target);
  if (!event.target.value && selects.length > 1) {
    event.target.closest("label").remove();
    (selects[index + 1] ?? selects[index - 1]).focus();
  }
  refresh();
});

refresh();
