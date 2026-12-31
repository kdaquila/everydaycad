import { Fragment } from "react";

import { DropdownMenuSeparator, DropdownSubmenu } from "@/components/ui/dropdown-menu";
import { Menubar, MenubarContent, MenubarMenu, MenubarTrigger } from "@/components/ui/menubar";
import { type Command, commands, MENUS } from "@/commands/commands";
import { SHAPE_TOOLS } from "@/commands/toolPlaces";
import { Icon } from "@/pieces/Icon";
import { useRender } from "@/render/state";
import logo from "@/logo.svg?no-inline";

import { CommandButton } from "./CommandButton";
import { CommandMenuItem } from "./CommandMenuItem";
import { FileMenu } from "./FileMenu";
import { LayoutMenu } from "./LayoutMenu";
import { NoticeBar } from "./NoticeBar";

/** The name that a command is under in its menu, if it is in a smaller one. All ways to draw a shape are. */
const nameOver = ({ id, under }: Command) =>
  under ?? SHAPE_TOOLS.find(({ tools }) => tools.some((tool) => tool === id))?.label;

/** The lines of a menu. Those that are under the same name are in a smaller menu, where the first is. */
function Lines({ all }: { all: Command[] }) {
  return all.map((command, index) => {
    const { id, startsGroup } = command;
    const under = nameOver(command);
    const before = all[index - 1];
    if (under && before && nameOver(before) === under) return null;
    return (
      <Fragment key={id}>
        {startsGroup && <DropdownMenuSeparator />}
        {under ? (
          <DropdownSubmenu
            label={
              <>
                <Icon name={under === "Line" ? "line" : command.icon} />
                <span>{under}</span>
                <span className="ml-auto">
                  <Icon name="aside" />
                </span>
              </>
            }
          >
            {all
              .filter((each) => nameOver(each) === under)
              .map((each) => (
                <CommandMenuItem key={each.id} command={each} />
              ))}
          </DropdownSubmenu>
        ) : (
          <CommandMenuItem command={command} />
        )}
      </Fragment>
    );
  });
}

function Menus() {
  // The only thing that some browsers can't do. It is found out right after the start.
  useRender((state) => state.canRender);
  return (
    <Menubar aria-label="Menus">
      {MENUS.map((menu) => (
        <MenubarMenu key={menu}>
          <MenubarTrigger>{menu}</MenubarTrigger>
          <MenubarContent sideOffset={2}>
            <Lines
              all={commands.filter((command) => command.menu === menu && !command.isHidden?.())}
            />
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
      {/* Closer than the rest, as the text beside it has room of its own, for the background of File. */}
      <img className="-mr-2.75 size-tool shrink-0 max-md:hidden" src={logo} alt="" />
      {/* At least as wide as the menus. The name takes what is left, and never asks for more. */}
      <div className="group/bar relative flex min-w-fit flex-1 gap-3">
        <div className="flex min-w-fit flex-2 flex-col">
          {/* The app's name goes first when there is little room. If the two don't fit side by side,
              the file takes the line, and the app's name wraps to under it, where it is cut off. */}
          <div className="flex h-bar-line w-0 min-w-full flex-wrap-reverse content-end gap-x-1 overflow-clip max-lg:group-has-data-news/bar:min-w-36">
            <span className="flex h-bar-line items-center pl-2.5 text-muted max-lg:hidden">
              EverydayCAD
            </span>
            <FileMenu />
          </div>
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
