import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { TooltipProvider } from "@/components/ui/tooltip";

import { Gallery } from "./Gallery";

const root = document.getElementById("root");
if (!root) throw new Error("The page has no #root element.");

createRoot(root).render(
  <StrictMode>
    <TooltipProvider delay={500}>
      <Gallery />
    </TooltipProvider>
  </StrictMode>,
);
