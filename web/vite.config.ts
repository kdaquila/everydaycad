import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite-plus";

import { pythonServer } from "./dev-server.ts";

export default defineConfig({
  plugins: [react(), tailwindcss(), pythonServer()],
  // The licenses of the packages that end up in the page have to come with it.
  build: { license: { fileName: "licenses.md" } },
  resolve: { tsconfigPaths: true },
  test: {
    environment: "jsdom",
    setupFiles: "src/testSetup.ts",
    globalSetup: "src/testEngine.ts",
    pool: "threads", // A new thread for each file starts faster than a new process, above all on Windows.
    // A busy computer can take several times longer than usual.
    testTimeout: 20_000,
    hookTimeout: 20_000,
    tags: [{ name: "dormant", description: "Only runs when asked for, with `npm run dormant`." }],
  },
});
