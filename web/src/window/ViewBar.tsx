import { type CommandId, commandOf } from "@/commands/commands";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Icon } from "@/pieces/Icon";
import { ToolGroup } from "@/pieces/ToolButton";

import { CommandButton } from "./CommandButton";
import { CommandMenuItem } from "./CommandMenuItem";

const groups: CommandId[][] = [
  ["snapping"],
  ["showGrid", "showOrigin", "xray"],
  ["section"],
  ["orthographic", "zoomToFit"],
  ["wireframe", "shaded", "edges", "materials"],
];

const sectioning: CommandId[] = ["editSection", "flipSection"];
/** For Material preview. Picking one shows it right away. */
const lights: CommandId[] = ["studio", "workshop", "outdoors"];

/** More about a button, in a menu behind the arrow beside it. */
function MoreMenu({ label, ids }: { label: string; ids: CommandId[] }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={label}
        className="flex h-control w-5 items-center justify-center text-muted hover:bg-raised hover:text-text aria-expanded:bg-raised"
      >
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
  return (
    // In a narrow view it wraps. What is beside a short row can still be clicked.
    <div
      role="toolbar"
      aria-label="View"
      className="pointer-events-none! flex flex-wrap justify-end gap-2 *:pointer-events-auto"
    >
      {groups.map((ids) => (
        <ToolGroup key={ids[0]} isOverView>
          {ids.map((id) => (
            <CommandButton key={id} id={id} compact />
          ))}
          {ids.includes("section") && <MoreMenu label="Section" ids={sectioning} />}
          {ids.includes("materials") && <MoreMenu label="Light" ids={lights} />}
        </ToolGroup>
      ))}
    </div>
  );
}
