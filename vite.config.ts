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
      "part:all": {
        command: "node --version",
        dependsOn: ["part:page", "part:server", "part:engine", "part:package"],
      },
      // Each has its own machines on GitHub.
      "part:page": { command: "node --version", dependsOn: ["web:test"] },
      "part:server": {
        command: "node --version",
        dependsOn: ["engine:test:server", "engine:test:saving", "web:test:state"],
      },
      "part:engine": {
        command: "node --version",
        dependsOn: ["engine:test:1", "engine:test:2", "web:test:python"],
      },
      // All that isn't a test. GitHub runs `npm run check:package` on this machine too.
      "part:package": {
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
          'vp test run --maxWorkers=6 "--exclude=**/*.python.test.*" --tagsFilter=!dormant --reporter=default --reporter=junit --outputFile.junit=../node_modules/.tmp/page-tests.xml',
        cwd: "web",
        dependsOn: ["engine:install"],
      },
      // Those that compare the page with the engine. They run beside the tests of the engine, and
      // those in `state` beside the tests of the server, as there is room for them.
      "web:test:python": {
        command:
          'vp test run --maxWorkers=2 .python.test "--exclude=src/state/**" --tagsFilter=!dormant --reporter=default --reporter=junit --outputFile.junit=../node_modules/.tmp/page-python-tests.xml',
        cwd: "web",
        dependsOn: ["engine:install"],
      },
      "web:test:state": {
        command:
          "vp test run --maxWorkers=1 --dir=src/state .python.test --tagsFilter=!dormant --reporter=default --reporter=junit --outputFile.junit=../node_modules/.tmp/page-state-tests.xml",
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
      // Two of them side by side on one machine. `test_server.py` takes longer than the others of its
      // machine together, so those have room for `test_blend.py`, the slowest of the engine. All new
      // files go by their first letters: up to `test_me`, and what is after.
      "engine:test:server": {
        command: `${pytest} tests/test_server.py --junitxml=../node_modules/.tmp/server-tests.xml`,
        dependsOn: ["engine:install"],
      },
      "engine:test:saving": {
        command: `${pytest} tests/test_saving.py tests/test_importing.py tests/test_blend.py --junitxml=../node_modules/.tmp/saving-tests.xml`,
        dependsOn: ["engine:install"],
      },
      "engine:test:1": {
        command: `${pytest} --ignore=tests/test_importing.py --ignore=tests/test_blend.py "--ignore-glob=tests/test_[n-z]*.py" "--ignore-glob=tests/test_m[i-z]*.py" --junitxml=../node_modules/.tmp/engine-tests-1.xml`,
        dependsOn: ["engine:install"],
      },
      "engine:test:2": {
        command: `${pytest} --ignore=tests/test_server.py --ignore=tests/test_saving.py "--ignore-glob=tests/test_[!m-z]*.py" "--ignore-glob=tests/test_m[!i-z]*.py" --junitxml=../node_modules/.tmp/engine-tests-2.xml`,
        dependsOn: ["engine:install"],
      },
    },
  },
});
