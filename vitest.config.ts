import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/*/test/**/*.test.ts"],
    // Some tests start the CLI or the observer as separate processes. With every test file running at
    // once on a busy computer that can take over 5 seconds (the default), though nothing is stuck.
    testTimeout: 20_000,
    coverage: {
      provider: "v8",
      include: ["packages/*/src/**"],
      exclude: ["**/*.gen.ts", "**/cli.ts"],
      reporter: ["text-summary", "lcov"],
    },
  },
});
