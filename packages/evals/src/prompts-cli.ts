// Usage: pnpm prompts [--open]   (writes dist/prompts/index.html; no model calls)
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { REPO_ROOT } from "@gaka/harness";
import { collectPrompts, renderPromptBook } from "./prompt-book.ts";

const { values } = parseArgs({ options: { open: { type: "boolean", default: false } } });
const outDir = join(REPO_ROOT, "dist/prompts");
mkdirSync(outDir, { recursive: true });
const file = join(outDir, "index.html");
writeFileSync(file, renderPromptBook(await collectPrompts()));
console.log(file);
if (values.open) spawnSync("open", [file], { stdio: "inherit" });
