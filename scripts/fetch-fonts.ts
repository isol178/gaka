// Downloads the fonts the renderer draws text with into packages/renderer/fonts/ (not in git: they
// are 16 MB). Each URL names a fixed revision and each file must match its hash, so every computer
// draws the same letters. Files that are already there and match are left alone.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { setTimeout } from "node:timers/promises";
import { FONTS } from "@gaka/renderer";
import { fontPath } from "@gaka/renderer/node";

const NOTO =
  "https://raw.githubusercontent.com/notofonts/noto-cjk/f8d157532fbfaeda587e826d4cd5b21a49186f7c";
const GOOGLE =
  "https://raw.githubusercontent.com/google/fonts/ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9/ofl";

const SOURCES: Record<keyof typeof FONTS, { url: string; sha256: string }> = {
  sans: {
    url: `${NOTO}/Sans/SubsetOTF/JP/NotoSansJP-Medium.otf`,
    sha256: "f396a3b57256e4515be9cb41f7aac54766d654890082a9f1b5c2451b5c093d8a",
  },
  serif: {
    url: `${NOTO}/Serif/SubsetOTF/JP/NotoSerifJP-Medium.otf`,
    sha256: "f3a906cadd27f812a8b4b18618fa750928e65339fb372bd3f825f24e3271180b",
  },
  heavy: {
    url: `${GOOGLE}/delagothicone/DelaGothicOne-Regular.ttf`,
    sha256: "4ff87a0965f1b0505e5a2c58424bc6ad3cff27e56a82f21c2fc9d6b0e3857ee2",
  },
  hand: {
    url: `${GOOGLE}/yuseimagic/YuseiMagic-Regular.ttf`,
    sha256: "82098615f39ed9da6a8ccc674b9006e49c70dd5b775a7a1697f6bedd22ce25a2",
  },
};

/** Tries per file: waits of 2, 4 and 8 seconds in between. */
const ATTEMPTS = 4;

const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");

/** Downloads a file, waiting and trying again when the server or the network fails for a moment. */
async function download(url: string): Promise<Buffer> {
  for (let attempt = 1; ; attempt++) {
    let problem: string;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
      if (res.ok) return Buffer.from(await res.arrayBuffer());
      problem = `HTTP ${res.status}`;
      if (res.status < 500 && res.status !== 429) attempt = ATTEMPTS;
    } catch (err) {
      problem = err instanceof Error ? err.message : String(err);
    }
    if (attempt >= ATTEMPTS) throw new Error(`${url}: ${problem}`);
    console.log(`${url}: ${problem}; trying again`);
    await setTimeout(2000 * 2 ** (attempt - 1));
  }
}

async function fetchFont(name: keyof typeof FONTS): Promise<void> {
  const path = fontPath(name);
  const { url, sha256: want } = SOURCES[name];
  if (existsSync(path) && sha256(readFileSync(path)) === want) return;
  const data = await download(url);
  const got = sha256(data);
  if (got !== want) throw new Error(`${url}: sha256 is ${got}, expected ${want}`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.tmp`, data);
  renameSync(`${path}.tmp`, path);
  console.log(`fetched ${FONTS[name].file}`);
}

await Promise.all((Object.keys(FONTS) as (keyof typeof FONTS)[]).map(fetchFont));
console.log("fonts are ready");
