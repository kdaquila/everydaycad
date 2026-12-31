import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import { cn } from "cn";
import { type ReactNode, useRef } from "react";

export const DropdownMenu = MenuPrimitive.Root;
export const DropdownMenuTrigger = MenuPrimitive.Trigger;

export function DropdownMenuContent({
  sideOffset = 4,
  anchor,
  side,
  alignOffset,
  collisionAvoidance,
  ...props
}: MenuPrimitive.Popup.Props &
  Pick<
    MenuPrimitive.Positioner.Props,
    "sideOffset" | "anchor" | "side" | "alignOffset" | "collisionAvoidance"
  >) {
  const popup = useRef<HTMLDivElement>(null);
  return (
    <MenuPrimitive.Portal>
      <MenuPrimitive.Positioner
        align="start"
        sideOffset={sideOffset}
        anchor={anchor}
        side={side}
        alignOffset={alignOffset}
        collisionAvoidance={collisionAvoidance}
        className="z-40"
      >
        <MenuPrimitive.Popup
          ref={popup}
          // What was chosen may want the focus. The menu's button only gets it back after Esc.
          finalFocus={(closedBy) => closedBy === "keyboard" && !popup.current?.dataset.chosen}
          className="max-h-(--available-height) max-w-[min(30rem,var(--available-width))] min-w-50 overflow-y-auto rounded-float bg-float p-1.5 shadow-float outline-none"
          {...props}
        />
      </MenuPrimitive.Positioner>
    </MenuPrimitive.Portal>
  );
}

const menuLine =
  "group flex h-control cursor-default items-center gap-2.5 rounded-control px-2 outline-none aria-disabled:text-unavailable data-highlighted:bg-accent data-highlighted:text-on-accent aria-disabled:data-highlighted:bg-raised aria-disabled:data-highlighted:text-muted";

export function DropdownMenuItem({
  className,
  closeOnClick = true,
  onClick,
  ...props
}: MenuPrimitive.Item.Props) {
  return (
    <MenuPrimitive.Item
      className={cn(menuLine, className)}
      closeOnClick={closeOnClick}
      onClick={(event) => {
        // In a menu inside another one, both of them close.
        const menus = document.querySelectorAll<HTMLElement>("[role=menu]");
        if (closeOnClick) for (const menu of menus) menu.dataset.chosen = "true";
        onClick?.(event);
      }}
      {...props}
    />
  );
}

/** Lines that belong together, under a heading. */
export function DropdownMenuGroup({ label, children }: { label?: ReactNode; children: ReactNode }) {
  return (
    <MenuPrimitive.Group className="break-inside-avoid not-last:pb-1.5">
      {label && (
        <MenuPrimitive.GroupLabel className="px-2 py-1 text-small text-muted">
          {label}
        </MenuPrimitive.GroupLabel>
      )}
      {children}
    </MenuPrimitive.Group>
  );
}

/** A line that opens another menu beside it. */
export function DropdownSubmenu({ name, children }: { name: ReactNode; children: ReactNode }) {
  return (
    <MenuPrimitive.SubmenuRoot>
      <MenuPrimitive.SubmenuTrigger className={cn(menuLine, "data-popup-open:bg-raised")}>
        {name}
      </MenuPrimitive.SubmenuTrigger>
      <DropdownMenuContent side="right" sideOffset={2} alignOffset={-6}>
        {children}
      </DropdownMenuContent>
    </MenuPrimitive.SubmenuRoot>
  );
}

export function DropdownMenuSeparator() {
  return <MenuPrimitive.Separator className="mx-1 my-1.5 h-px bg-border" />;
}
