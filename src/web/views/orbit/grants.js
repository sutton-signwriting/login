const filter = document.querySelector("#grant-filter");
if (filter) {
  const matches = document.querySelectorAll("#grant-matches li");
  filter.parentElement.hidden = false;
  filter.addEventListener("input", () => {
    const term = filter.value.trim().toLowerCase();
    for (const match of matches) match.hidden = !match.textContent.toLowerCase().includes(term);
  });
}
