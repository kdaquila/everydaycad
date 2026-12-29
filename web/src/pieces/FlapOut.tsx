import { cn } from "cn";
import { type ReactNode, useRef, useState } from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

import { Icon, type IconName } from "./Icon";
import { TipCard } from "./Tip";
import { toolRow } from "./ToolButton";

const ALL_GREY = "None of these can be used right now. Click to see them.";

/** A row among tool buttons that opens a menu beside the panel, for what is rarely used. */
export function FlapOut({
  icon,
  name,
  label = name,
  inUse,
  areAllGrey,
  side = "right",
  panel,
  children,
}: {
  icon: IconName;
  name: string;
  /** For screen readers, if the name says too little without what is around it. */
  label?: string;
  /** The name of the tool in it that is in use. Lights up the row. */
  inUse?: string;
  /** Greys out the row and says so. It still opens, as each tool in it says why it is grey. */
  areAllGrey?: boolean;
  side?: "left" | "right";
  /** What it opens beside. Without this, that is its own row. */
  panel?: () => Element | null | undefined;
  children: ReactNode;
}) {
  const row = useRef<HTMLButtonElement>(null);
  /** As high as the row, and as wide as the panel. */
  const besidePanel = () => ({
    contextElement: row.current ?? undefined,
    getBoundingClientRect() {
      if (!row.current) return new DOMRect(); // It went away while this was still open.
      const { top, height } = row.current.getBoundingClientRect();
      const { left, width } = (panel?.() ?? row.current).getBoundingClientRect();
      return new DOMRect(left, top, width, height);
    },
  });
  const isGrey = areAllGrey && !inUse;
  const [isOpen, setIsOpen] = useState(false);
  return (
    <DropdownMenu open={isOpen} onOpenChange={setIsOpen}>
      {/* While it is open, the card would be on top of the menu. */}
      <Tooltip disabled={!isGrey || isOpen} disableHoverablePopup>
        <TooltipTrigger
          render={
            <DropdownMenuTrigger
              ref={row}
              aria-label={label}
              aria-description={inUse ? `${inUse} is in use` : isGrey ? ALL_GREY : undefined}
              className={cn(
                toolRow,
                inUse ? "bg-accent text-on-accent" : "hover:bg-raised aria-expanded:bg-raised",
                !inUse && (isGrey ? "text-unavailable" : "text-text"),
              )}
            >
              <span className={cn("contents", isGrey && "[&_svg]:opacity-45")}>
                <Icon name={icon} />
              </span>
              <span className="flex-1 leading-tight">{name}</span>
              <span className={cn("-mx-1.5", side === "left" && "rotate-180")}>
                <Icon name="aside" />
              </span>
            </DropdownMenuTrigger>
          }
        />
        <TooltipContent side={side}>
          <TipCard name={name} whyNot={ALL_GREY} />
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        anchor={besidePanel}
        side={side}
        alignOffset={-4} // The first line is level with the row.
        // In a low window it moves up or down, and in a narrow one it goes under or over the row.
        collisionAvoidance={{ side: "flip", align: "shift", fallbackAxisSide: "end" }}
      >
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
