import { commandOf, type CommandId, runCommand, whyNotRun } from "@/commands/commands";
import type { IconName } from "@/pieces/Icon";
import { MenuAction } from "@/pieces/MenuAction";

/** A command in a menu of something. Commands work on what is selected, and opening the menu selects that. */
export function CommandAction({
  id,
  name,
  icon,
}: {
  id: CommandId;
  name?: string;
  icon?: IconName;
}) {
  const command = commandOf(id);
  return (
    <MenuAction
      icon={icon ?? command.icon}
      name={name ?? command.name}
      shortcut={command.keys?.[0]}
      help={command.help}
      whyNot={whyNotRun(command)}
      onClick={() => runCommand(command)}
    />
  );
}
