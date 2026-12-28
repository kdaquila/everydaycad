import { defineConfig } from "vite-plus";

const ignorePatterns = [".claude/**", "docs/mockup/**", "engine/**", "experiments/**"];
const engine = "uv run --no-sync --directory engine";

export default defineConfig({
  fmt: {
    ignorePatterns: [
      ...ignorePatterns,
      "**/*.md",
      "**/*.ecad.json",
      "web/src/format.ts",
      "web/src/server/messages.ts",
    ],
  },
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
  // What `npx everydaycad` starts. Node doesn't run TypeScript inside node_modules.
  pack: { entry: { everydaycad: "web/launcher/main.ts" }, outDir: "dist", dts: false },
  // `npm run check` runs all of these, and keeps going when one fails.
  run: {
    bail: false,
    cache: false,
    tasks: {
      "check:all": {
        command: "node --version",
        dependsOn: [
          "types:python",
          "types:typescript",
          "messages:python",
          "messages:typescript",
          "web:check",
          "web:test",
          "web:build",
          "engine:lint",
          "engine:format",
          "engine:types",
          "engine:test",
        ],
      },
      // These four fail when the types no longer match the schemas. `npm run generate` fixes that.
      "types:python": {
        command: `${engine} datamodel-codegen --check`,
        dependsOn: ["engine:install"],
      },
      "types:typescript":
        "json2ts schema/ecad.schema.json node_modules/.tmp/format.ts && git diff --no-index --exit-code web/src/format.ts node_modules/.tmp/format.ts",
      "messages:python": {
        command: `${engine} datamodel-codegen --profile messages --check`,
        dependsOn: ["engine:install"],
      },
      "messages:typescript":
        "json2ts schema/messages.schema.json node_modules/.tmp/messages.ts && git diff --no-index --exit-code web/src/server/messages.ts node_modules/.tmp/messages.ts",
      "web:check": "vp check --continue-on-error --deny-warnings",
      // Some of these start the Python server. `tools/test-budget.ts` reads both reports of the tests.
      "web:test": {
        command:
          "vp test run --tagsFilter=!dormant --reporter=default --reporter=junit --outputFile.junit=../node_modules/.tmp/page-tests.xml",
        cwd: "web",
        dependsOn: ["engine:install"],
      },
      "web:build": { command: "vp build", cwd: "web" },
      // Compiled once here, or every Python that a test starts would do it again at the same time.
      "engine:install": "uv sync --locked --compile-bytecode --directory engine",
      "engine:lint": {
        command: `${engine} ruff check . ../tools ../examples`,
        dependsOn: ["engine:install"],
      },
      "engine:format": {
        command: `${engine} ruff format --check . ../tools ../examples`,
        dependsOn: ["engine:install"],
      },
      "engine:types": { command: `${engine} pyrefly check`, dependsOn: ["engine:install"] },
      "engine:test": {
        command: `${engine} pytest -q --junitxml=../node_modules/.tmp/engine-tests.xml`,
        dependsOn: ["engine:install"],
      },
    },
  },
});
