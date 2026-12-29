export default {
  extends: ["@commitlint/config-conventional"],
  // Dependabot capitalizes its subjects ("Bump ..."), and no option turns that off.
  ignores: [(message: string) => /^Signed-off-by: dependabot\[bot\] /m.test(message)],
  rules: {
    "scope-enum": [
      1,
      "always",
      ["dsl", "renderer", "harness", "evals", "observer", "ci", "claude", "skills", "deps", "docs"],
    ],
    "body-max-line-length": [0],
  },
};
