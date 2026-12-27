import type { CommandId } from "@/commands/commands";
import { ToolGroup } from "@/pieces/ToolButton";

import { CommandButton } from "./CommandButton";

const groups: CommandId[][] = [
  ["snapping"],
  ["showGrid", "showOrigin", "xray"],
  ["orthographic", "zoomToFit"],
  ["wireframe", "shaded", "edges", "materials"],
];

export function ViewBar() {
  return (
    <div role="toolbar" aria-label="View" className="flex flex-wrap justify-end gap-2">
      {groups.map((ids) => (
        <ToolGroup key={ids[0]}>
          {ids.map((id) => (
            <CommandButton key={id} id={id} compact />
          ))}
        </ToolGroup>
      ))}
    </div>
  );
}
