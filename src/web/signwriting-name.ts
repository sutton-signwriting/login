import { fileURLToPath } from "node:url";
import { Router } from "express";
import { fsw, swu } from "@sutton-signwriting/core/core.js";
import ttf from "@sutton-signwriting/font-ttf";

const encodings = [
  { component: "fsw-sign", encoding: fsw, svg: ttf.fsw.signSvg },
  { component: "sgnw-sign", encoding: swu, svg: ttf.swu.signSvg },
];

export function signWritingName(value: string) {
  const signs = value.trim().split(/\s+/u);
  for (const { component, encoding, svg } of encodings) {
    if (signs.every(sign => {
      const parsed = encoding.parse.sign(sign);
      const { style, max, spatials } = parsed;
      if (style || !max || !spatials?.length || encoding.compose.sign(parsed) !== sign) return false;
      return max.every((bound, axis) => spatials.some(({ coord }) => coord[axis] < bound));
    })) {
      // Both component types use font-ttf. Use its SVG for the no-JavaScript fallback.
      return signs.map(sign => ({ component, sign, svg: svg(sign) }));
    }
  }
}

export function signWritingAssets() {
  const router = Router();
  const components = new URL("./sgnw-components/", import.meta.resolve("@sutton-signwriting/sgnw-components"));
  const fonts = new URL("./font/", import.meta.resolve("@sutton-signwriting/font-ttf"));
  router.get(/^\/sgnw-components\/([\w.-]+\.js)$/, (request, response) => {
    response.sendFile(request.params[0], { root: fileURLToPath(components) });
  });
  for (const name of ["SuttonSignWritingLine.ttf", "SuttonSignWritingFill.ttf"]) {
    router.get("/" + name, (_request, response) => response.sendFile(name, { root: fileURLToPath(fonts) }));
  }
  return router;
}
