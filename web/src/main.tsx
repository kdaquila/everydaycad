import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "./App";
import { useServer } from "./server/store";
import { followAddress } from "./state/address";
import { rememberFiles } from "./state/recent";

const root = document.getElementById("root");
if (!root) throw new Error("The page has no #root element.");

rememberFiles();
useServer.getState().connect();
followAddress();

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
