import { type ReactElement, useId } from "react";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Said } from "@/pieces/Said";

export interface TipText {
  name: string;
  shortcut?: string;
  help?: string;
  /** Why it can't be used right now. */
  whyNot?: string;
}

export function TipCard({ name, shortcut, help, whyNot }: TipText) {
  return (
    <>
      <div className="flex justify-between gap-4 font-semibold">
        {name}
        <span className="font-normal text-on-tip-muted">{shortcut}</span>
      </div>
      {whyNot && (
        <p className="mt-1.5 font-semibold text-on-tip-warning">
          <Said text={whyNot} />
        </p>
      )}
      {help && (
        <p className="mt-1.5">
          <Said text={help} />
        </p>
      )}
    </>
  );
}

/** The card that explains a control when you hover over it or focus it, and greys it out if it must. */
export function Tip({
  name,
  shortcut,
  help,
  whyNot,
  side,
  children,
}: TipText & { side?: "bottom" | "left" | "right"; children: ReactElement }) {
  const reasonId = useId();
  return (
    <Tooltip disableHoverablePopup>
      {/* Screen readers don't read the card, so the reason is also here for them. */}
      {whyNot && (
        <span id={reasonId} hidden>
          <Said text={whyNot} />
        </span>
      )}
      <TooltipTrigger
        render={children}
        closeOnClick={!whyNot}
        aria-disabled={Boolean(whyNot)}
        aria-describedby={whyNot && reasonId}
      />
      <TooltipContent side={side}>
        <TipCard {...{ name, shortcut, help, whyNot }} />
      </TooltipContent>
    </Tooltip>
  );
}
