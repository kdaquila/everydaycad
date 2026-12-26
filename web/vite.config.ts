import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite-plus";

import { pythonServer } from "./dev-server.ts";

export default defineConfig({
  plugins: [react(), tailwindcss(), pythonServer()],
  resolve: { tsconfigPaths: true },
  test: { environment: "jsdom", setupFiles: "src/testSetup.ts" },
});
