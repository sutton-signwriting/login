for (const field of document.querySelectorAll("textarea[name=assessment]")) {
  const count = field.form.querySelector("output");
  function update() {
    count.textContent = field.value.length + " / " + field.maxLength;
  }
  field.addEventListener("input", update);
  update();
}
