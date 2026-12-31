import { Button } from "@/components/ui/button";
import type { Sketch } from "@/format";
import { Tip } from "@/pieces/Tip";
import { selectItems } from "@/sketch/tools/editing/editing";
import { letGoOf } from "@/sketch/tools/editing/changes";
import { drawingsIn } from "@/state/linework";

/** Says that its lines can be changed one by one after this. */
export const LET_GO = "Makes its lines loose, so that each can be changed and moved by itself.";

/** The imported drawings that are still one piece, in the sketch's panel. */
export function HeldDrawings({ sketch }: { sketch: Sketch }) {
  const drawings = [...drawingsIn(sketch)];
  if (!drawings.length) return null;
  return (
    <div className="scrollbar-room flex max-h-32 flex-col overflow-y-auto">
      {drawings.map(([name, ids]) => (
        <div key={name} className="flex items-center gap-2">
          <Tip
            name={name}
            help="An imported drawing, held as one piece. Click to select all of it."
            side="bottom"
          >
            <button
              type="button"
              className="h-control min-w-0 flex-1 truncate rounded-control text-left hover:text-accent"
              onClick={() => selectItems(ids)}
            >
              {name}
            </button>
          </Tip>
          <Tip name="Let go" help={LET_GO} side="bottom">
            <Button variant="link" className="shrink-0" onClick={() => letGoOf(name)}>
              Let go
            </Button>
          </Tip>
        </div>
      ))}
    </div>
  );
}
