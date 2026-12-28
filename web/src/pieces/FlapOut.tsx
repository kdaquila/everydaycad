import { cn } from "cn";
import { type ReactNode, useRef } from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

import { Icon, type IconName } from "./Icon";
import { toolRow } from "./ToolButton";

/** A row among tool buttons that opens a menu beside the panel, for what is rarely used. */
export function FlapOut({
  icon,
  name,
  label = name,
  inUse,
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
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        ref={row}
        aria-label={label}
        aria-description={inUse && `${inUse} is in use`}
        className={cn(
          toolRow,
          inUse ? "bg-accent text-on-accent" : "text-text hover:bg-raised aria-expanded:bg-raised",
        )}
      >
        <Icon name={icon} />
        <span className="flex-1 leading-tight">{name}</span>
        <span className={cn("-mx-1.5", side === "left" && "rotate-180")}>
          <Icon name="aside" />
        </span>
      </DropdownMenuTrigger>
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
