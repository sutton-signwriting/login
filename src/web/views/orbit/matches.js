for (const form of document.querySelectorAll(".matches")) {
  const counts = form.querySelector("[role=status]");
  function summarize() {
    const links = form.querySelectorAll('input[value="link"]:checked').length;
    const declines = form.querySelectorAll('input[value="decline"]:checked').length;
    counts.textContent = [counts.dataset.link + " " + links, counts.dataset.decline + " " + declines].join(" · ");
  }
  form.addEventListener("change", summarize);
  window.addEventListener("pageshow", summarize);
  counts.hidden = false;
}
