import { Popover as PopoverPrimitive } from "@base-ui/react/popover";
import { cn } from "cn";

export const Popover = PopoverPrimitive.Root;
export const PopoverTrigger = PopoverPrimitive.Trigger;

export function PopoverContent({ className, ...props }: PopoverPrimitive.Popup.Props) {
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Positioner align="start" sideOffset={4} className="z-30">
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
