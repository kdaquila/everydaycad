import { defineConfig } from "vite-plus";

const ignorePatterns = ["docs/mockup/**", "engine/**", "experiments/**"];
const engine = "uv run --no-sync --directory engine";

export default defineConfig({
  fmt: { ignorePatterns: [...ignorePatterns, "**/*.md"] },
  lint: {
    ignorePatterns,
    plugins: ["eslint", "typescript", "unicorn", "oxc", "react", "jsx-a11y", "import", "vitest"],
    categories: { correctness: "error", suspicious: "error" },
    rules: {
      "react/rules-of-hooks": "error",
      "react/exhaustive-deps": "error",
      "react/react-in-jsx-scope": "off",
    },
    options: { typeAware: true, typeCheck: true },
  },
  // `npm run check` runs all of these, and keeps going when one fails.
  run: {
    bail: false,
    cache: false,
    tasks: {
      "check:all": {
        command: "node --version",
        dependsOn: [
          "web:check",
          "web:test",
          "web:build",
          "engine:lint",
          "engine:format",
          "engine:types",
          "engine:test",
        ],
      },
      "web:check": "vp check --continue-on-error --deny-warnings",
      "web:test": { command: "vp test run", cwd: "web" },
      "web:build": { command: "vp build", cwd: "web" },
      "engine:install": "uv sync --locked --directory engine",
      "engine:lint": { command: `${engine} ruff check`, dependsOn: ["engine:install"] },
      "engine:format": { command: `${engine} ruff format --check`, dependsOn: ["engine:install"] },
      "engine:types": { command: `${engine} pyrefly check`, dependsOn: ["engine:install"] },
      "engine:test": { command: `${engine} pytest`, dependsOn: ["engine:install"] },
    },
  },
});
