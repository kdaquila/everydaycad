import { defineConfig } from "vite-plus";

const ignorePatterns = [".claude/**", "docs/mockup/**", "engine/**", "experiments/**"];
const engine = "uv run --no-sync --directory engine";
const pytest = `${engine} pytest -q -p no:cacheprovider`;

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
        dependsOn: ["check:page", "check:server", "check:engine", "check:package"],
      },
      // Each has its own machines on GitHub.
      "check:page": { command: "node --version", dependsOn: ["web:test"] },
      "check:server": {
        command: "node --version",
        dependsOn: ["engine:test:server", "engine:test:saving"],
      },
      "check:engine": { command: "node --version", dependsOn: ["engine:test:1", "engine:test:2"] },
      // All that isn't a test. GitHub runs `npm run check:package` on this machine too.
      "check:package": {
        command: "node --version",
        dependsOn: [
          "types:python",
          "types:typescript",
          "messages:python",
          "messages:typescript",
          "web:check",
          "web:build",
          "engine:lint",
          "engine:format",
          "engine:types",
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
      // Some of these start the Python server. `tools/test-times.ts` reads the reports of all tests.
      "web:test": {
        command:
          "vp test run --maxWorkers=6 --tagsFilter=!dormant --reporter=default --reporter=junit --outputFile.junit=../node_modules/.tmp/page-tests.xml",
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
      // Side by side on one machine. Imports go with the server, as they use the CAD engine that its
      // tests leave running. All new files go by their first letter.
      "engine:test:server": {
        command: `${pytest} tests/test_server.py tests/test_importing.py --junitxml=../node_modules/.tmp/server-tests.xml`,
        dependsOn: ["engine:install"],
      },
      "engine:test:saving": {
        command: `${pytest} tests/test_saving.py --junitxml=../node_modules/.tmp/saving-tests.xml`,
        dependsOn: ["engine:install"],
      },
      "engine:test:1": {
        command: `${pytest} --ignore=tests/test_importing.py "--ignore-glob=tests/test_[m-z]*.py" --junitxml=../node_modules/.tmp/engine-tests-1.xml`,
        dependsOn: ["engine:install"],
      },
      "engine:test:2": {
        command: `${pytest} --ignore=tests/test_server.py --ignore=tests/test_saving.py "--ignore-glob=tests/test_[!m-z]*.py" --junitxml=../node_modules/.tmp/engine-tests-2.xml`,
        dependsOn: ["engine:install"],
      },
    },
  },
});
