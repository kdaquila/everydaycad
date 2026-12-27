import { cn } from "cn";
import type { ReactNode } from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ResizablePanel } from "@/components/ui/resizable";
import { Icon } from "@/pieces/Icon";
import { MenuAction } from "@/pieces/MenuAction";
import { choosePanel, PANELS, type Side, useWindow } from "@/state/window";

import { FoldButton } from "./FoldButton";
import { panels, useTitleOf } from "./panels";
import { usePlace } from "./usePlace";

/** The name of the panel at a side. Click it to show another one there. */
function PanelMenu({ side, isSideways }: { side: Side; isSideways: boolean }) {
  const shown = useWindow((state) => state.shows[side]);
  const titleOf = useTitleOf();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className={cn(
          "flex min-w-0 items-center gap-1 hover:bg-raised aria-expanded:bg-raised",
          isSideways ? "w-full flex-col py-2 text-muted hover:text-text" : "h-full pr-1.5 pl-3",
        )}
      >
        <span className={isSideways ? "[writing-mode:vertical-rl]" : "truncate"}>
          {titleOf(shown)}
        </span>
        <Icon name="down" />
      </DropdownMenuTrigger>
      {/* The name is still there after choosing, so the keyboard can go on from it. */}
      <DropdownMenuContent finalFocus={(closedBy) => closedBy === "keyboard"}>
        {PANELS.map((name) => (
          <MenuAction
            key={name}
            icon={panels[name].icon}
            name={titleOf(name)}
            isOn={name === shown}
            onClick={() => choosePanel(side, name)}
          />
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** A place at the side of the window for one panel, which can be resized and folded. It goes in a `PanelGroup`. */
export function SidePanel({ side, children }: { side: Side; children: ReactNode }) {
  const { isOpen, props } = usePlace(side);
  const title = panels[useWindow((state) => state.shows[side])].title;
  const isSideways = !isOpen && side !== "under";
  return (
    <ResizablePanel {...props}>
      <h2
        className={cn(
          "flex shrink-0 bg-tabs",
          isSideways ? "flex-col-reverse" : "h-tool items-center",
        )}
      >
        <PanelMenu side={side} isSideways={isSideways} />
        <FoldButton place={side} title={title} isOpen={isOpen} isSideways={isSideways} />
      </h2>
      {/* Only hidden while folded, so half-typed text is still there afterwards. */}
      <div hidden={!isOpen} className="min-h-0 flex-1">
        {children}
      </div>
    </ResizablePanel>
  );
}
