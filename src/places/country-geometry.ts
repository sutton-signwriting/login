import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { countryCodePattern } from "./reference.js";

type Polygon = [longitude: number, latitude: number][][];
type CountryFeature = {
  properties: { ADMIN: string; ISO_A2_EH: string; ISO_A2: string };
  geometry: { type: "Polygon"; coordinates: Polygon } | { type: "MultiPolygon"; coordinates: Polygon[] };
};

function projectCountryGeometry() {
  const directory = new URL("../../../vendor/natural-earth/", import.meta.url);
  const source = JSON.parse(readFileSync(new URL("map-source.json", directory), "utf8"));
  const bytes = readFileSync(new URL("ne_110m_admin_0_countries.geojson", directory));
  if (createHash("sha256").update(bytes).digest("hex") !== source.sha256) {
    throw new Error("Checksum mismatch for Natural Earth country geometry.");
  }

  const { features } = JSON.parse(bytes.toString("utf8")) as { features: CountryFeature[] };
  return features.map(({ properties, geometry }) => {
    const code = [properties.ISO_A2_EH, properties.ISO_A2].find(value => countryCodePattern.test(value));
    const polygons = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
    const path = polygons.flatMap(polygon => polygon.map(ring => {
      const points = ring.map(([longitude, latitude]) => {
        const x = (180 + longitude) * 2;
        const y = (90 - latitude) * 2;
        return `${x.toFixed(2)},${y.toFixed(2)}`;
      });
      return `M${points.join("L")}Z`;
    })).join("");
    return { code, path, name: properties.ADMIN };
  });
}

export const countryGeometry = projectCountryGeometry();
