import { cn } from "cn";
import { type ReactNode, useEffect, useRef, useState } from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

import { Icon, type IconName } from "./Icon";
import { TipCard } from "./Tip";
import { toolRow } from "./ToolButton";

const ALL_GREY = "None of these can be used right now. Click to see them.";

// In a low window it moves up or down, and in a narrow one it goes under or over the row.
const AVOIDANCE = { side: "flip", align: "shift", fallbackAxisSide: "end" } as const;

/** A row can be cut off by the edge of the window. What opens beside it still has to fit in. */
const insideWindow = (top: number, height: number) =>
  Math.max(0, Math.min(top, window.innerHeight - height));

/** A row among tool buttons that opens a menu beside the panel, for what is rarely used. */
export function FlapOut({
  icon,
  name,
  label = name,
  inUse,
  areAllGrey,
  side = "right",
  panel,
  box,
  boxFocus,
  returnsFocus,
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
  /** Is there instead of the menu, and stays until this is gone. It says itself how to close it. */
  box?: ReactNode;
  /** What gets the focus when the box opens. Without this, the first control in it. */
  boxFocus?: () => HTMLElement | null;
  /** The row gets the focus when the box goes away. For when that was done with the keyboard. */
  returnsFocus?: boolean;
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
      return new DOMRect(left, insideWindow(top, height), width, height);
    },
  });
  /** Where the row was when the box opened. The box stays there, whatever moves around it. */
  const pinnedTop = useRef<number>(undefined);
  const besidePinned = () => ({
    contextElement: row.current ?? undefined,
    getBoundingClientRect() {
      const { left, top, width, height } = besidePanel().getBoundingClientRect();
      pinnedTop.current ??= top;
      return new DOMRect(left, insideWindow(pinnedTop.current, height), width, height);
    },
  });
  const hasBox = box !== undefined;
  const hadBox = useRef(false);
  useEffect(() => {
    if (hadBox.current && !hasBox) {
      pinnedTop.current = undefined;
      if (returnsFocus) row.current?.focus();
    }
    hadBox.current = hasBox;
  }, [hasBox, returnsFocus]);

  const isGrey = areAllGrey && !inUse;
  const [isOpen, setIsOpen] = useState(false);
  return (
    <DropdownMenu open={isOpen && !hasBox} onOpenChange={(open) => setIsOpen(open && !hasBox)}>
      {/* While it is open, the card would be on top of the menu. */}
      <Tooltip disabled={!isGrey || isOpen || hasBox} disableHoverablePopup>
        <TooltipTrigger
          render={
            <DropdownMenuTrigger
              ref={row}
              aria-label={label}
              {...(hasBox && { "aria-expanded": true })}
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
        collisionAvoidance={AVOIDANCE}
      >
        {children}
      </DropdownMenuContent>
      <Popover open={hasBox}>
        <PopoverContent
          aria-label={label}
          anchor={besidePinned}
          side={side}
          alignOffset={-4}
          collisionAvoidance={AVOIDANCE}
          initialFocus={boxFocus}
          finalFocus={false}
          className="flex w-60 min-w-0 flex-col overflow-hidden outline-none"
        >
          {box}
        </PopoverContent>
      </Popover>
    </DropdownMenu>
  );
}
