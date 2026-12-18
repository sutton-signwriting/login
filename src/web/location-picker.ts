const countryForm = document.querySelector<HTMLFormElement>("#choose-country");
const country = countryForm?.querySelector<HTMLSelectElement>("#country");
const picker = countryForm?.dataset.picker;
const target = picker ? "#regions" : "#location-selection";
const selection = document.querySelector(target);

if (countryForm && country && selection) {
  countryForm.hidden = false;
  let pending: AbortController | undefined;

  country.addEventListener("change", async () => {
    pending?.abort();
    const request = new AbortController();
    pending = request;

    const url = new URL(picker ?? countryForm.action, document.baseURI);
    url.searchParams.set("country", country.value);
    selection.setAttribute("aria-busy", "true");
    if (picker) selection.replaceChildren();
    selection.querySelector("fieldset")?.setAttribute("disabled", "");

    try {
      const response = await fetch(url, { signal: request.signal });
      if (!response.ok) throw new Error("Could not load subdivisions.");
      const page = new DOMParser().parseFromString(await response.text(), "text/html");
      const updated = page.querySelector(target);
      if (!updated && !(picker && !country.value)) throw new Error("Missing location selection.");
      if (!request.signal.aborted) {
        selection.replaceChildren(...Array.from(updated?.children ?? []));
        selection.removeAttribute("aria-busy");
      }
    } catch {
      if (request.signal.aborted) return;
      if (!picker) return window.location.assign(url);
      selection.removeAttribute("aria-busy");
      countryForm.querySelector<HTMLButtonElement>('button[value="country"]')?.focus();
    }
  });
}
