import type { ComponentType } from "react";

import { CamerasPanel } from "@/cameras/CamerasPanel";
import { MaterialsPanel } from "@/material/MaterialsPanel";
import type { PanelName } from "@/state/window";
import { StepsPanel } from "@/steps/StepsPanel";

import { HistoryPanel } from "./HistoryPanel";
import { OutlinePanel } from "./OutlinePanel";
import { ToolsPanel } from "./ToolsPanel";
import { VariablesPanel } from "./VariablesPanel";

/** What each panel is called, and what is in it. */
export const panels: Record<PanelName, { title: string; Content: ComponentType }> = {
  tools: { title: "Tools", Content: ToolsPanel },
  outline: { title: "Outline", Content: OutlinePanel },
  steps: { title: "Steps", Content: StepsPanel },
  variables: { title: "Variables", Content: VariablesPanel },
  materials: { title: "Materials", Content: MaterialsPanel },
  history: { title: "History", Content: HistoryPanel },
  cameras: { title: "Cameras", Content: CamerasPanel },
};

/** What is in a panel. */
export function PanelBody({ name }: { name: PanelName }) {
  const { Content } = panels[name];
  return (
    <div className="@container h-full overflow-auto">
      <Content />
    </div>
  );
}
