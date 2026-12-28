import { type Command, runCommand } from "@/commands/commands";
import { MenuAction } from "@/pieces/MenuAction";

import { useCommandState } from "./useCommandState";

/** The menu line for one of the commands in the list. */
export function CommandMenuItem({
  command,
  tipSide,
}: {
  command: Command;
  tipSide?: "left" | "right";
}) {
  return (
    <MenuAction
      icon={command.icon}
      name={command.name}
      shortcut={command.keys?.[0]}
      help={command.help}
      tipSide={tipSide}
      {...useCommandState(command)}
      onClick={() => runCommand(command)}
    />
  );
}
