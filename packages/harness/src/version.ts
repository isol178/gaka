// Which Gaka painted a run. No Node here: the pages show it too (version-read.ts reads it).

export interface GakaVersion {
  /** package.json's version: the last release, which later commits still carry. */
  version: string;
  /** The full commit id. Absent outside a git checkout. */
  commit?: string;
  /** The code had changes that were in no commit, so `commit` is not exactly what ran. */
  dirty?: true;
}

/** As the recap and the pages show it, such as "0.1.0（69a8fcf）". */
export function versionLabel(v: GakaVersion | undefined): string {
  if (v === undefined) return "記録なし";
  // 0.0.0 is what package.json says before the first release.
  const name = v.version === "0.0.0" ? "リリース前" : v.version;
  if (v.commit === undefined) return name;
  return `${name}（${v.commit.slice(0, 7)}${v.dirty ? "、未コミットの変更あり" : ""}）`;
}

/** Whether a value read from a file is a version. */
export function isGakaVersion(value: unknown): value is GakaVersion {
  const v = (value ?? {}) as Record<string, unknown>;
  return (
    typeof v.version === "string" &&
    (v.commit === undefined || (typeof v.commit === "string" && /^[0-9a-f]{40}$/.test(v.commit))) &&
    (v.dirty === undefined || v.dirty === true)
  );
}
