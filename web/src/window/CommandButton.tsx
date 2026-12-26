import { type CommandId, commandOf, runCommand } from "@/commands/commands";
import { ToolButton } from "@/pieces/ToolButton";

import { useCommandState } from "./useCommandState";

/** The button for one of the commands in the list. */
export function CommandButton({ id, compact }: { id: CommandId; compact?: boolean }) {
  const command = commandOf(id);
  return (
    <ToolButton
      compact={compact}
      icon={command.icon}
      name={command.name}
      shortcut={command.keys?.[0]}
      help={command.help}
      {...useCommandState(command)}
      onClick={() => runCommand(command)}
    />
  );
}
