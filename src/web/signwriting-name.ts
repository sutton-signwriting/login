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
    const plainSigns = signs.map(sign => {
      const parsed = encoding.parse.sign(sign);
      const { max, spatials } = parsed;
      if (!max || !spatials?.length || encoding.compose.sign(parsed) !== sign ||
          !max.every((bound, axis) => spatials.some(({ coord }) => coord[axis] < bound))) return undefined;
      // User-supplied style strings stay in the editor. The preview renders the glyphs in the site style.
      return encoding.compose.sign({ ...parsed, style: undefined });
    });
    if (plainSigns.every(sign => sign !== undefined)) {
      // Both component types use font-ttf. Use its SVG for the no-JavaScript fallback.
      return plainSigns.map(sign => ({ component, sign, svg: svg(sign) }));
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
