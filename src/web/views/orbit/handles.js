const handle = document.querySelector('input[name="username"]');
for (const button of document.querySelectorAll('button[value^="handle:"]')) {
  button.addEventListener("click", event => {
    event.preventDefault();
    handle.value = button.value.slice("handle:".length);
    handle.focus();
  });
}
