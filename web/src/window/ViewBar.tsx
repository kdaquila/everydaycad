import type { CommandId } from "@/commands/commands";
import { ToolGroup } from "@/pieces/ToolButton";
import { useRender } from "@/render/state";
import { useView } from "@/view/view";

import { CommandButton } from "./CommandButton";
import { ViewOptions } from "./ViewOptions";

const groups: CommandId[][] = [["snapping"], ["xray", "wireframe", "shaded", "edges", "realistic"]];

export function ViewBar() {
  const canRender = useRender((state) => state.canRender);
  const isReal = useView((view) => view.shading === "realistic");
  return (
    // In a narrow view it wraps. What is beside a short row can still be clicked.
    <div
      role="toolbar"
      aria-label="View"
      className="pointer-events-none! flex flex-wrap justify-end gap-2 *:pointer-events-auto"
    >
      {/* At the left end, so that nothing else moves when it comes and goes. */}
      {canRender && isReal && (
        <ToolGroup>
          <CommandButton id="render" compact />
        </ToolGroup>
      )}
      {groups.map((ids) => (
        <ToolGroup key={ids[0]}>
          {ids.map((id) => (
            <CommandButton key={id} id={id} compact />
          ))}
          {ids.includes("realistic") && <ViewOptions />}
        </ToolGroup>
      ))}
    </div>
  );
}
