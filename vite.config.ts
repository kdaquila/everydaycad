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
  pack: { entry: { everydaycad: "web/launcher/start-package.js" }, outDir: "dist", dts: false },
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
        dependsOn: [
          "engine:test:server",
          "engine:test:blend",
          "engine:test:beside",
          "web:test:python",
        ],
      },
      "part:engine": {
        command: "node --version",
        dependsOn: ["engine:test:1", "engine:test:2", "engine:test:3", "web:test:tools"],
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
      // Those that compare the page with the engine. The ones of the sketch tools run beside the tests
      // of the engine, and the others beside those of the server, as there is room for them.
      "web:test:python": {
        command:
          'vp test run --maxWorkers=2 .python.test "--exclude=src/sketch/tools/**" --tagsFilter=!dormant --reporter=default --reporter=junit --outputFile.junit=../node_modules/.tmp/page-python-tests.xml',
        cwd: "web",
        dependsOn: ["engine:install"],
      },
      "web:test:tools": {
        command:
          "vp test run --maxWorkers=2 --dir=src/sketch/tools .python.test --tagsFilter=!dormant --reporter=default --reporter=junit --outputFile.junit=../node_modules/.tmp/page-tools-tests.xml",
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
      // Each of these takes about as long, with three of them side by side on a machine. All but the
      // first go by the first letter of a file, and the last one has every letter that no other has.
      "engine:test:server": {
        command: `${pytest} tests/test_server.py tests/test_saving.py --junitxml=../node_modules/.tmp/server-tests.xml`,
        dependsOn: ["engine:install"],
      },
      "engine:test:blend": {
        command: `${pytest} "--ignore-glob=tests/test_[!b]*.py" --junitxml=../node_modules/.tmp/blend-tests.xml`,
        dependsOn: ["engine:install"],
      },
      "engine:test:beside": {
        command: `${pytest} --ignore=tests/test_server.py --ignore=tests/test_saving.py "--ignore-glob=tests/test_[!ghips]*.py" --junitxml=../node_modules/.tmp/beside-tests.xml`,
        dependsOn: ["engine:install"],
      },
      "engine:test:1": {
        command: `${pytest} "--ignore-glob=tests/test_[!acde]*.py" --junitxml=../node_modules/.tmp/engine-tests-1.xml`,
        dependsOn: ["engine:install"],
      },
      "engine:test:2": {
        command: `${pytest} "--ignore-glob=tests/test_[!jmnru]*.py" --junitxml=../node_modules/.tmp/engine-tests-2.xml`,
        dependsOn: ["engine:install"],
      },
      "engine:test:3": {
        command: `${pytest} "--ignore-glob=tests/test_[a-eg-jmnprsu]*.py" --junitxml=../node_modules/.tmp/engine-tests-3.xml`,
        dependsOn: ["engine:install"],
      },
    },
  },
});
