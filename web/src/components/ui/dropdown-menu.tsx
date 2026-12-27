import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import { cn } from "cn";
import { useRef } from "react";

export const DropdownMenu = MenuPrimitive.Root;
export const DropdownMenuTrigger = MenuPrimitive.Trigger;

export function DropdownMenuContent({
  sideOffset = 4,
  anchor,
  ...props
}: MenuPrimitive.Popup.Props & Pick<MenuPrimitive.Positioner.Props, "sideOffset" | "anchor">) {
  const popup = useRef<HTMLDivElement>(null);
  return (
    <MenuPrimitive.Portal>
      <MenuPrimitive.Positioner
        align="start"
        sideOffset={sideOffset}
        anchor={anchor}
        className="z-40"
      >
        <MenuPrimitive.Popup
          ref={popup}
          // What was chosen may want the focus. The menu's button only gets it back after Esc.
          finalFocus={(closedBy) => closedBy === "keyboard" && !popup.current?.dataset.chosen}
          className="max-h-(--available-height) min-w-50 overflow-y-auto rounded-float bg-float p-1.5 shadow-float outline-none"
          {...props}
        />
      </MenuPrimitive.Positioner>
    </MenuPrimitive.Portal>
  );
}

export function DropdownMenuItem({
  className,
  closeOnClick = true,
  onClick,
  ...props
}: MenuPrimitive.Item.Props) {
  return (
    <MenuPrimitive.Item
      className={cn(
        "group flex h-control cursor-default items-center gap-2.5 rounded-control px-2 outline-none aria-disabled:text-unavailable data-highlighted:bg-accent data-highlighted:text-on-accent aria-disabled:data-highlighted:bg-raised aria-disabled:data-highlighted:text-muted",
        className,
      )}
      closeOnClick={closeOnClick}
      onClick={(event) => {
        const menu = event.currentTarget.closest<HTMLElement>("[role=menu]");
        if (menu && closeOnClick) menu.dataset.chosen = "true";
        onClick?.(event);
      }}
      {...props}
    />
  );
}

export function DropdownMenuSeparator() {
  return <MenuPrimitive.Separator className="mx-1 my-1.5 h-px bg-border" />;
}
