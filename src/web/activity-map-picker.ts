const countryPicker = document.querySelector<HTMLSelectElement>("#map-country");
const world = document.querySelector<SVGSVGElement>("#activity-world");

if (countryPicker && world) {
  const shapes = new Map(Array.from(world.querySelectorAll<SVGPathElement>("path[data-country]"))
    .map(path => [path.dataset.country, path]));
  let highlighted: SVGPathElement | undefined;
  const highlightCountry = () => {
    highlighted?.classList.remove("map-highlight");
    highlighted = shapes.get(countryPicker.value);
    highlighted?.classList.add("map-highlight");
  };
  countryPicker.addEventListener("input", highlightCountry);
  highlightCountry();
}
