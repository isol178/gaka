// Words for people that the terminal, the recap and the watch page share. No runtime imports, so
// the browser bundle stays small.
import type { Check } from "./requirements.ts";

export const CHECK_LABEL: Record<Check["result"], string> = {
  met: "満たした",
  partly: "一部",
  unmet: "満たしていない",
};
