import { cn } from "cn";
import { type ReactNode, useEffect, useRef } from "react";
import { usePanelRef } from "react-resizable-panels";

import { type PanelProps, ResizablePanel } from "@/components/ui/resizable";
import { Icon, type IconName } from "@/pieces/Icon";
import { type PanelName, setPanel, useWindow } from "@/state/window";

const FOLDED = 36;
const arrows: Record<PanelName, [open: IconName, folded: IconName]> = {
  tools: ["left", "right"],
  model: ["right", "left"],
  material: ["down", "up"],
  notes: ["down", "up"],
  history: ["down", "up"],
  variables: ["down", "up"],
};

/** A panel at the edge of the window, which can be resized and folded down to its title. */
export function SidePanel({
  name,
  title,
  size,
  minSize,
  children,
}: Pick<PanelProps, "minSize"> & {
  name: PanelName;
  title: string;
  size: number;
  children: ReactNode;
}) {
  const isOpen = useWindow((state) => state.open[name]);
  const panel = usePanelRef();
  const lastSize = useRef(size);
  const isSideways = !isOpen && (name === "tools" || name === "model");

  useEffect(() => {
    if (isOpen === !panel.current?.isCollapsed()) return;
    if (isOpen) panel.current?.resize(lastSize.current);
    else panel.current?.collapse();
  }, [isOpen, panel]);

  const [whenOpen, whenFolded] = arrows[name];
  return (
    <ResizablePanel
      panelRef={panel}
      collapsible
      collapsedSize={FOLDED}
      defaultSize={isOpen ? size : FOLDED}
      minSize={minSize}
      groupResizeBehavior="preserve-pixel-size"
      className="flex flex-col bg-surface"
      onResize={() => {
        const nowOpen = !panel.current?.isCollapsed();
        if (nowOpen) lastSize.current = panel.current?.getSize().inPixels ?? size;
        if (nowOpen !== useWindow.getState().open[name]) setPanel(name, nowOpen);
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
