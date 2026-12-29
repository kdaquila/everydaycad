import { describe } from "@/model/names";
import { useCurrentDocument } from "@/state/file";
import type { Picked } from "@/model/selection";

/** Such as "Top of Base", with the engine's name, as that is what scripts and agents call it. */
export function ThingName({ thing }: { thing: Picked }) {
  const document = useCurrentDocument();
  const isNamed = !["part", "step", "joint", "rigid_group", "link"].includes(thing.kind);
  return (
    <>
      <span className="text-text">{describe(thing, document)}</span>
      {isNamed && <span className="ml-2 text-muted">{thing.name}</span>}
    </>
  );
}
