import { type ComponentType, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";

import { MaterialPanel } from "@/material/MaterialPanel";
import { NotesPanel, useNotesTitle } from "@/notes/NotesPanel";
import type { IconName } from "@/pieces/Icon";
import { PANELS, type PanelName } from "@/state/window";

import { HistoryPanel } from "./HistoryPanel";
import { OutlinePanel } from "./OutlinePanel";
import { ToolsPanel } from "./ToolsPanel";
import { VariablesPanel } from "./VariablesPanel";

/** What each panel is called, and what is in it. */
export const panels: Record<PanelName, { title: string; icon: IconName; Content: ComponentType }> =
  {
    tools: { title: "Tools", icon: "sketch", Content: ToolsPanel },
    outline: { title: "Outline", icon: "part", Content: OutlinePanel },
    material: { title: "Material", icon: "materials", Content: MaterialPanel },
    variables: { title: "Variables", icon: "dimension", Content: VariablesPanel },
    notes: { title: "Notes", icon: "note", Content: NotesPanel },
    history: { title: "History", icon: "history", Content: HistoryPanel },
  };

/** The title of any panel, with what there is to know without opening it. */
export function useTitleOf() {
  const notes = useNotesTitle();
  return (name: PanelName) => (name === "notes" ? notes : panels[name].title);
}

/**
 * Every panel is drawn once, in an element of its own that moves to where the panel is. So what was
 * typed in it, and what was folded out, is still there after it changes places.
 */
const boxes = new Map<PanelName, HTMLElement>();

function boxOf(name: PanelName) {
  const box = boxes.get(name) ?? document.createElement("div");
  box.className = "@container h-full overflow-auto";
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
  }, [name]);
  return <div ref={spot} className="h-full" />;
}
