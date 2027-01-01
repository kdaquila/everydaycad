import { cn } from "cn";
import type { ReactNode } from "react";

import { ResizablePanel } from "@/components/ui/resizable";
import { type Side, SIDES } from "@/state/window";

import { FoldButton } from "./FoldButton";
import { panels } from "./panels";
import { usePlace } from "./usePlace";

/** The panel at a side of the window, which can be resized and folded. It goes in a `PanelGroup`. */
export function SidePanel({ side, children }: { side: Side; children: ReactNode }) {
  const { isOpen, props } = usePlace(side);
  const { title } = panels[SIDES[side]];
  const isSideways = !isOpen && side !== "under";
  return (
    <ResizablePanel {...props}>
      <h2
        className={cn(
          "flex shrink-0 bg-tabs",
          isSideways ? "flex-col-reverse" : "h-tool items-center",
        )}
      >
        <span
          className={
            isSideways
              ? "flex w-full items-center py-2 text-muted [writing-mode:vertical-rl]"
              : "min-w-0 truncate pl-3"
          }
        >
          {title}
        </span>
        <FoldButton place={side} title={title} isOpen={isOpen} isSideways={isSideways} />
      </h2>
      {/* Only hidden while folded, so half-typed text is still there afterwards. */}
      <div hidden={!isOpen} className="min-h-0 flex-1">
        {children}
      </div>
    </ResizablePanel>
  );
}
