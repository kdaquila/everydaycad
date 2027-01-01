import { type ComponentType, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";

import { CamerasPanel } from "@/cameras/CamerasPanel";
import { MaterialsPanel } from "@/material/MaterialsPanel";
import type { IconName } from "@/pieces/Icon";
import { PANELS, type PanelName } from "@/state/window";
import { StepsPanel } from "@/steps/StepsPanel";

import { HistoryPanel } from "./HistoryPanel";
import { OutlinePanel } from "./OutlinePanel";
import { ToolsPanel } from "./ToolsPanel";
import { VariablesPanel } from "./VariablesPanel";

/** What each panel is called, and what is in it. */
export const panels: Record<PanelName, { title: string; icon: IconName; Content: ComponentType }> =
  {
    tools: { title: "Tools", icon: "sketch", Content: ToolsPanel },
    outline: { title: "Outline", icon: "part", Content: OutlinePanel },
    steps: { title: "Steps", icon: "steps", Content: StepsPanel },
    variables: { title: "Variables", icon: "dimension", Content: VariablesPanel },
    materials: { title: "Materials", icon: "materials", Content: MaterialsPanel },
    history: { title: "History", icon: "history", Content: HistoryPanel },
    cameras: { title: "Cameras", icon: "camera", Content: CamerasPanel },
  };

/**
 * Every panel is drawn once, in an element of its own that moves to where the panel is. So what was
 * typed in it, and what was folded out, is still there after it changes places.
 */
const boxes = new Map<PanelName, HTMLElement>();

function boxOf(name: PanelName) {
  const box = boxes.get(name) ?? document.createElement("div");
  box.className = "@container h-full overflow-auto";
  box.dataset.panelBox = "";
  boxes.set(name, box);
  return box;
}

/** What is in the panels. `PanelBody` says where. */
export function PanelContents() {
  return PANELS.map((name) => {
    const { Content } = panels[name];
    return createPortal(<Content />, boxOf(name), name);
  });
}

/** The spot where a panel shows. */
export function PanelBody({ name }: { name: PanelName }) {
  const spot = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = boxOf(name);
    const { scrollTop } = box;
    spot.current?.append(box);
    box.scrollTop = scrollTop; // The browser forgets it when an element moves.
    // So it does for what scrolls inside it, which has to see to that itself.
    box.dispatchEvent(new Event("moved"));
  }, [name]);
  return <div ref={spot} className="h-full" />;
}
