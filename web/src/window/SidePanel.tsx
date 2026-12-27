import { cn } from "cn";
import type { ReactNode } from "react";
import { usePanelRef } from "react-resizable-panels";

import { ResizablePanel } from "@/components/ui/resizable";
import { Icon, type IconName } from "@/pieces/Icon";
import { followPanel } from "@/state/layouts";
import { PANEL_SIZES, type PanelName, setPanel, useWindow } from "@/state/window";

import { FOLDED, idOf } from "./PanelGroup";

const arrows: Record<PanelName, [open: IconName, folded: IconName]> = {
  tools: ["left", "right"],
  model: ["right", "left"],
  material: ["down", "up"],
  notes: ["down", "up"],
  history: ["down", "up"],
  variables: ["down", "up"],
};

/** A panel at the edge of the window, which can be resized and folded down to its title. It goes in a `PanelGroup`. */
export function SidePanel({
  name,
  title,
  children,
}: {
  name: PanelName;
  title: string;
  children: ReactNode;
}) {
  const isOpen = useWindow((state) => state.open[name]);
  const panel = usePanelRef();
  const isSideways = !isOpen && (name === "tools" || name === "model");

  const [whenOpen, whenFolded] = arrows[name];
  return (
    <ResizablePanel
      id={idOf(name)}
      panelRef={panel}
      collapsible
      collapsedSize={FOLDED}
      // Always the same, as changing it would end a drag. `PanelGroup` folds it before it shows.
      defaultSize={PANEL_SIZES[name].usual}
      minSize={PANEL_SIZES[name].least}
      groupResizeBehavior="preserve-pixel-size"
      className="flex flex-col bg-surface"
      onResize={({ inPixels }) => {
        if (!inPixels) return; // The column that it is in was folded. That says nothing about this one.
        const nowOpen = !panel.current?.isCollapsed();
        if (nowOpen !== useWindow.getState().open[name]) followPanel(name, nowOpen);
      }}
    >
      <h2 className="shrink-0 bg-tabs">
        <button
          type="button"
          aria-expanded={isOpen}
          aria-label={title}
          className={cn(
            "flex w-full items-center justify-between text-muted hover:text-text aria-expanded:text-text",
            isSideways ? "flex-col gap-2 py-2" : "h-tool pr-2",
          )}
          onClick={() => setPanel(name, !isOpen)}
        >
          <span
            className={cn(
              isSideways
                ? "order-1 [writing-mode:vertical-rl]"
                : "flex h-full items-center px-3 in-aria-expanded:bg-surface",
            )}
          >
            {title}
          </span>
          <Icon name={isOpen ? whenOpen : whenFolded} />
        </button>
      </h2>
      {/* Only hidden while folded, so half-typed text is still there afterwards. */}
      <div hidden={!isOpen} className="min-h-0 flex-1 overflow-auto">
        {children}
      </div>
    </ResizablePanel>
  );
}
