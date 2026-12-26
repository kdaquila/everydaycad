import react from "@vitejs/plugin-react";
import { defineConfig } from "vite-plus";

import { pythonServer } from "./dev-server.ts";

export default defineConfig({
  plugins: [react(), pythonServer()],
  test: { environment: "jsdom" },
});
