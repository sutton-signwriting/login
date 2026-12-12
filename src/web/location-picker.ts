const countryForm = document.querySelector<HTMLFormElement>("#choose-country");
const country = countryForm?.querySelector<HTMLSelectElement>("#country");
const selection = document.querySelector("#location-selection");

if (countryForm && country && selection) {
  countryForm.hidden = false;
  let pending: AbortController | undefined;

  country.addEventListener("change", async () => {
    pending?.abort();
    const request = new AbortController();
    pending = request;

    const url = new URL(countryForm.action);
    url.searchParams.set("country", country.value);
    selection.setAttribute("aria-busy", "true");
    selection.querySelector("fieldset")?.setAttribute("disabled", "");

    try {
      const response = await fetch(url, { signal: request.signal });
      if (!response.ok) throw new Error("Could not load subdivisions.");
      const page = new DOMParser().parseFromString(await response.text(), "text/html");
      const updated = page.querySelector("#location-selection");
      if (!updated) throw new Error("Missing location selection.");
      if (!request.signal.aborted) {
        selection.replaceChildren(...Array.from(updated.children));
        selection.removeAttribute("aria-busy");
      }
    } catch {
      if (!request.signal.aborted) window.location.assign(url);
    }
  });
}
