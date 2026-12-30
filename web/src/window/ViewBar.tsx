import { type CommandId, commandOf } from "@/commands/commands";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Icon } from "@/pieces/Icon";
import { ToolGroup } from "@/pieces/ToolButton";
import { useRender } from "@/render/state";
import { useView } from "@/view/view";

import { CommandButton } from "./CommandButton";
import { CommandMenuItem } from "./CommandMenuItem";
import { moreButton, ViewOptions } from "./ViewOptions";

const groups: CommandId[][] = [
  ["snapping"],
  ["section"],
  ["orthographic", "zoomToFit"],
  ["xray", "wireframe", "shaded", "edges", "realistic"],
];

const sectioning: CommandId[] = ["editSection", "flipSection"];

/** More about a button, in a menu behind the arrow beside it. */
function MoreMenu({ label, ids }: { label: string; ids: CommandId[] }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label={label} className={moreButton}>
        <Icon name="down" />
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        {ids.map((id) => (
          <CommandMenuItem key={id} command={commandOf(id)} />
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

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
          {ids.includes("section") && <MoreMenu label="Section" ids={sectioning} />}
          {ids.includes("realistic") && <ViewOptions />}
        </ToolGroup>
      ))}
    </div>
  );
}
