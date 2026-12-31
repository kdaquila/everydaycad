import { describe } from "@/model/names";
import { useCurrentDocument } from "@/state/file";
import type { Picked } from "@/model/selection";

/** Such as "Top of Base", on one line. What scripts call it isn't here: Copy name gives that. */
export function ThingName({ thing }: { thing: Picked }) {
  const words = describe(thing, useCurrentDocument());
  return (
    <span className="block max-w-60 truncate text-text" title={words}>
      {words}
    </span>
  );
}
