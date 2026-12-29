// Usage: pnpm bundle:check   (writes nothing)
// Bundles the renderer and the DSL check for a browser: fails if either gets a Node-only import.
import { build } from "esbuild";

await build({
  stdin: {
    contents: `export { validatePainting } from "@gaka/dsl"; export { render } from "@gaka/renderer";`,
    resolveDir: import.meta.dirname,
  },
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  write: false,
  logLevel: "warning",
});
console.log("the renderer bundles for a browser");
