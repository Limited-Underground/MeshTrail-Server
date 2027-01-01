import js from "@eslint/js";
import globals from "globals";
import { readFileSync } from "node:fs";

// The admin screen is several scripts that use each other's functions: what one declares at the top, the others know.
const page = "server/TrailServer.Api/wwwroot/";
const PARTS = ["admin.js", "calls.js", "urgent.js", "board.js", "home.js", "search.js", "maps.js", "gateways.js", "firmware.js"];
const topOf = file => Object.fromEntries([...readFileSync(new URL(page + file, import.meta.url), "utf8").matchAll(/^(?:async )?(?:const|let|function) .*$/gm)]
  .flatMap(([line]) => [...line.replace(/^(?:async )?(?:const|let|function) /, "").matchAll(/(?:^|, )([A-Za-z_]\w*)(?= = |;|\()/g)].map(m => [m[1], "writable"])));

export default [
  { ignores: ["**/vendor/**", "**/bin/**", "**/obj/**", "docs/**"] },
  js.configs.recommended,
  { files: ["**/*.mjs"], languageOptions: { globals: globals.node } },
  {
    rules: { "no-unused-vars": ["error", { varsIgnorePattern: "^(_|show(Bars|Home)$)" }], "no-redeclare": ["error", { builtinGlobals: false }] },
  },
  {
    files: ["server/TrailServer.Api/wwwroot/*.js"],
    languageOptions: { sourceType: "script", globals: { ...globals.browser, maplibregl: "readonly", pmtiles: "readonly", showBars: "readonly", qrcode: "readonly" } },
  },
  { files: [page + "demo.js"], languageOptions: { globals: topOf("calls.js") } },
  ...PARTS.map(file => ({
    files: [page + file], rules: { "no-unused-vars": ["error", { vars: "local" }] },
    languageOptions: { globals: Object.assign({}, ...PARTS.filter(other => other !== file).map(topOf)) },
  })),
];
