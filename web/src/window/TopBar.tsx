import { Fragment } from "react";

import { DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { Menubar, MenubarContent, MenubarMenu, MenubarTrigger } from "@/components/ui/menubar";
import { commands, MENUS } from "@/commands/commands";
import logo from "@/logo.svg?no-inline";

import { CommandButton } from "./CommandButton";
import { CommandMenuItem } from "./CommandMenuItem";
import { FileMenu } from "./FileMenu";
import { LayoutMenu } from "./LayoutMenu";
import { NoticeBar } from "./NoticeBar";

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

/** The open file above the menus, and beside them what is always at hand. */
export function TopBar() {
  return (
    <header className="flex h-bar shrink-0 items-center gap-3 bg-bar px-2 max-sm:gap-1">
      <img className="size-tool shrink-0 max-md:hidden" src={logo} alt="" />
      {/* At least as wide as the menus. The name takes what is left, and never asks for more. */}
      <div className="group/bar relative flex min-w-fit flex-1 gap-3">
        <div className="flex min-w-fit flex-2 flex-col">
          <FileMenu />
          <Menus />
        </div>
        <NoticeBar />
      </div>
      <div className="flex items-center">
        <CommandButton id="undo" compact />
        <CommandButton id="redo" compact />
        <CommandButton id="search" compact />
      </div>
      <div className="flex min-w-0 items-center">
        <LayoutMenu />
        <span className="contents max-sm:hidden">
          <CommandButton id="saveLayout" compact />
        </span>
      </div>
    </header>
  );
}
