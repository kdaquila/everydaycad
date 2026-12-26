import { Tooltip as TooltipPrimitive } from "@base-ui/react/tooltip";
import { useRef } from "react";

export const TooltipProvider = TooltipPrimitive.Provider;

export function Tooltip(props: TooltipPrimitive.Root.Props) {
  const actions = useRef<TooltipPrimitive.Root.Actions>(null);
  return (
    <TooltipPrimitive.Root
      actionsRef={actions}
      onOpenChange={(_, details) => {
        if (details.reason !== "escape-key") return;
        // The card would use up the key press. This closes it, and lets Esc do its real job too.
        details.cancel();
        details.allowPropagation();
        actions.current?.close();
      }}
      {...props}
    />
  );
}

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
