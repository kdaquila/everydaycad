import { Popover as PopoverPrimitive } from "@base-ui/react/popover";
import { cn } from "cn";

export const Popover = PopoverPrimitive.Root;
export const PopoverTrigger = PopoverPrimitive.Trigger;

export function PopoverContent({
  className,
  anchor,
  side,
  alignOffset,
  collisionAvoidance,
  ...props
}: PopoverPrimitive.Popup.Props &
  Pick<
    PopoverPrimitive.Positioner.Props,
    "anchor" | "side" | "alignOffset" | "collisionAvoidance"
  >) {
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Positioner
        align="start"
        sideOffset={4}
        anchor={anchor}
        side={side}
        alignOffset={alignOffset}
        collisionAvoidance={collisionAvoidance}
        className="z-30"
      >
        <PopoverPrimitive.Popup
          finalFocus={(closedBy) => closedBy === "keyboard"}
          className={cn(
            "max-h-(--available-height) min-w-(--anchor-width) overflow-y-auto rounded-float bg-float p-1.5 shadow-float",
            className,
          )}
          {...props}
        />
      </PopoverPrimitive.Positioner>
    </PopoverPrimitive.Portal>
  );
}
