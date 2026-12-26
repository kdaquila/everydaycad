import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import { cn } from "cn";

export const DropdownMenu = MenuPrimitive.Root;
export const DropdownMenuTrigger = MenuPrimitive.Trigger;

export function DropdownMenuContent({
  sideOffset = 4,
  ...props
}: MenuPrimitive.Popup.Props & Pick<MenuPrimitive.Positioner.Props, "sideOffset">) {
  return (
    <MenuPrimitive.Portal>
      <MenuPrimitive.Positioner align="start" sideOffset={sideOffset} className="z-40">
        <MenuPrimitive.Popup
          // After a click the view gets the keyboard back, instead of the menu's button.
          finalFocus={(closedBy) => closedBy === "keyboard"}
          className="max-h-(--available-height) min-w-50 overflow-y-auto rounded-float bg-float p-1.5 shadow-float outline-none"
          {...props}
        />
      </MenuPrimitive.Positioner>
    </MenuPrimitive.Portal>
  );
}

export function DropdownMenuItem({ className, ...props }: MenuPrimitive.Item.Props) {
  return (
    <MenuPrimitive.Item
      className={cn(
        "group flex h-control cursor-default items-center gap-2.5 rounded-control px-2 outline-none aria-disabled:text-unavailable data-highlighted:bg-accent data-highlighted:text-on-accent aria-disabled:data-highlighted:bg-raised aria-disabled:data-highlighted:text-muted",
        className,
      )}
      {...props}
    />
  );
}

export function DropdownMenuSeparator() {
  return <MenuPrimitive.Separator className="mx-1 my-1.5 h-px bg-border" />;
}
