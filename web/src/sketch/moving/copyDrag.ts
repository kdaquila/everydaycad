import type { Position, Sketch } from "@/format";
import { minus } from "@/sketch/handles";
import type { Drag } from "@/sketch/tools/editing/move";
import { openFile } from "@/state/file";

import { withCopy } from "./pieces";
import { useMoving } from "./store";

/**
 * Drags a copy of these away. It has no ties to anything that was there, so nothing can hold it, and
 * the engine isn't needed.
 */
export function startCopy(
  sketch: Sketch,
  items: string[],
  from: Position,
  show: (sketch: Sketch, moves: string[]) => void,
): Drag {
  return {
    pull({ at }) {
      const file = openFile();
      if (!file) return;
      const copied = minus(at, from);
      useMoving.setState({ copied });
      const copy = withCopy(file, sketch, items, copied);
      const drawn = new Set([...copy.sketch.points, ...copy.sketch.shapes].map(({ id }) => id));
      show(
        copy.sketch,
        [...copy.ids.values()].filter((id) => drawn.has(id)),
      );
    },
    finish: () => undefined,
    stop: () => useMoving.setState({ copied: undefined }),
  };
}
