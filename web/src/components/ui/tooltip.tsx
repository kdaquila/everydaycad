import { Tooltip as TooltipPrimitive } from "@base-ui/react/tooltip";

export const TooltipProvider = TooltipPrimitive.Provider;
export const Tooltip = TooltipPrimitive.Root;
export const TooltipTrigger = TooltipPrimitive.Trigger;

export function TooltipContent({
  side = "bottom",
  ...props
}: TooltipPrimitive.Popup.Props & Pick<TooltipPrimitive.Positioner.Props, "side">) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Positioner side={side} sideOffset={6} className="pointer-events-none z-50">
        <TooltipPrimitive.Popup
          className="max-w-72 min-w-40 rounded-float bg-tip px-3.5 py-3 text-on-tip shadow-float"
          {...props}
        />
      </TooltipPrimitive.Positioner>
    </TooltipPrimitive.Portal>
  );
}
