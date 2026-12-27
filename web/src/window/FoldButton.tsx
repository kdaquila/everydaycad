import { cn } from "cn";

import { Icon, type IconName } from "@/pieces/Icon";
import { type Place, setPlace } from "@/state/window";

const arrows: Record<Place, [open: IconName, folded: IconName]> = {
  left: ["left", "right"],
  right: ["right", "left"],
  under: ["down", "up"],
  bottom: ["down", "up"],
};

/** Folds a place down to its title, and back. It takes the rest of the title bar, so it's easy to hit. */
export function FoldButton({
  place,
  title,
  isOpen,
  isSideways,
}: {
  place: Place;
  title: string;
  isOpen: boolean;
  isSideways?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={`${isOpen ? "Fold" : "Unfold"} ${title}`}
      className={cn(
        "flex items-center text-muted hover:text-text",
        isSideways
          ? "h-tool w-full shrink-0 justify-center"
          : "h-full min-w-tool flex-1 justify-end pr-2",
      )}
      onClick={() => setPlace(place, !isOpen)}
    >
      <Icon name={arrows[place][isOpen ? 0 : 1]} />
    </button>
  );
}
