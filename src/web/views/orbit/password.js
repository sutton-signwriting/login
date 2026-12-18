const password = document.getElementById("password");
const reveal = document.querySelector('[aria-controls="password"]');
reveal.setAttribute("aria-label", reveal.dataset.show);
reveal.hidden = false;
reveal.addEventListener("click", () => {
  const show = password.type === "password";
  password.type = show ? "text" : "password";
  reveal.setAttribute("aria-label", show ? reveal.dataset.hide : reveal.dataset.show);
});
