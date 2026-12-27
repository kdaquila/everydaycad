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
  ["orthographic", "zoomToFit"],
  ["wireframe", "shaded", "edges", "materials"],
];

const lights: CommandId[] = ["studio", "workshop", "outdoors"];

/** The light for Material preview. Picking one shows it right away. */
function LightMenu() {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label="Light"
        className="flex h-control w-5 items-center justify-center text-muted hover:bg-raised hover:text-text aria-expanded:bg-raised"
      >
        <Icon name="down" />
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        {lights.map((id) => (
          <CommandMenuItem key={id} command={commandOf(id)} />
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function ViewBar() {
  return (
    <div role="toolbar" aria-label="View" className="flex flex-wrap justify-end gap-2">
      {groups.map((ids) => (
        <ToolGroup key={ids[0]}>
          {ids.map((id) => (
            <CommandButton key={id} id={id} compact />
          ))}
          {ids.includes("materials") && <LightMenu />}
        </ToolGroup>
      ))}
    </div>
  );
}
