import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "./App";
import { useServer } from "./server/store";

const root = document.getElementById("root");
if (!root) throw new Error("The page has no #root element.");

useServer.getState().connect();

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
