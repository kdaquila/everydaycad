import { Fragment } from "react";

import { DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { Menubar, MenubarContent, MenubarMenu, MenubarTrigger } from "@/components/ui/menubar";
import { type Command, commands, MENUS, commandOf, runCommand } from "@/commands/commands";
import { MenuAction } from "@/pieces/MenuAction";
import { useServer } from "@/server/store";
import { shortName } from "@/state/file";

import { CommandButton } from "./CommandButton";
import { NoticeBar } from "./NoticeBar";
import { useCommandState } from "./useCommandState";

function CommandMenuItem({ command }: { command: Command }) {
  return (
    <MenuAction
      icon={command.icon}
      name={command.name}
      shortcut={command.keys?.[0]}
      help={command.help}
      {...useCommandState(command)}
      onClick={() => runCommand(command)}
    />
  );
}

function Menus() {
  return (
    <Menubar aria-label="Menus">
      {MENUS.map((menu) => (
        <MenubarMenu key={menu}>
          <MenubarTrigger>{menu}</MenubarTrigger>
          <MenubarContent sideOffset={2}>
            {commands
              .filter((command) => command.menu === menu)
              .map((command) => (
                <Fragment key={command.id}>
                  {command.startsGroup && <DropdownMenuSeparator />}
                  <CommandMenuItem command={command} />
                </Fragment>
              ))}
          </MenubarContent>
        </MenubarMenu>
      ))}
    </Menubar>
  );
}

export function TopBar() {
  const name = useServer((server) => server.name);
  // Saving takes a moment after every change. Only say so when something is in the way.
  const isStuck = useServer(
    ({ saved, stuck, connection }) => !saved && (stuck || connection !== "connected"),
  );
  return (
    <header className="flex h-tool shrink-0 items-center gap-3 bg-bar px-2">
      <Menus />
      <p className="flex flex-1 justify-center gap-1 whitespace-nowrap font-medium max-sm:invisible">
        <span className="min-w-0 truncate">{name ? shortName(name) : "No file open"}</span>
        {isStuck && <span className="shrink-0 font-normal text-muted">(not saved)</span>}
      </p>
      <NoticeBar />
      <div className="flex items-center">
        <CommandButton id="undo" compact />
        <CommandButton id="redo" compact />
        <CommandButton id="search" compact />
      </div>
      <div className="flex items-center max-sm:hidden">
        {/* The only layout, until you can save your own. */}
        <button
          type="button"
          aria-pressed
          className="h-tool rounded-control bg-raised px-2.5"
          onClick={() => runCommand(commandOf("modelLayout"))}
        >
          Model
        </button>
        <CommandButton id="saveLayout" compact />
      </div>
    </header>
  );
}
