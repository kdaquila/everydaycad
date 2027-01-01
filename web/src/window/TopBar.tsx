import { Fragment, useLayoutEffect, useRef } from "react";

import { DropdownMenuSeparator, DropdownSubmenu } from "@/components/ui/dropdown-menu";
import { Menubar, MenubarContent, MenubarMenu, MenubarTrigger } from "@/components/ui/menubar";
import { Button } from "@/components/ui/button";
import { type Command, commandOf, commands, MENUS, runCommand } from "@/commands/commands";
import { SHAPE_TOOLS } from "@/commands/toolPlaces";
import { Icon } from "@/pieces/Icon";
import { Tip } from "@/pieces/Tip";
import { useRender } from "@/render/state";
import logo from "@/logo.svg?no-inline";

import { CommandMenuItem } from "./CommandMenuItem";
import { FileMenu } from "./FileMenu";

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

function SearchButton() {
  const { icon, name, keys } = commandOf("search");
  return (
    <Tip name={name} shortcut={keys?.[0]} side="bottom">
      <Button
        aria-label={name}
        className="gap-1.5 px-2"
        onClick={() => runCommand(commandOf("search"))}
      >
        <Icon name={icon} />
        <span className="group-data-[room~=no-words]/bar:hidden">Search</span>
      </Button>
    </Tip>
  );
}

/** What goes when there is little room, first to last. After that, the name of the file is cut off. */
const GOES = ["no-wordmark", "no-folder", "no-words"];

/** Leaves out only as much as it takes for the whole name of the file to fit. */
function useRoom() {
  const bar = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const element = bar.current;
    if (!element) return undefined;
    const fit = () => {
      for (let count = 0; count <= GOES.length; count++) {
        element.dataset.room = GOES.slice(0, count).join(" ");
        const name = element.querySelector("[data-file-name]");
        // The sizes are rounded, so one pixel too many can still fit.
        if (!name || name.scrollWidth <= name.clientWidth + 1) return;
      }
    };
    fit();
    const size = new ResizeObserver(fit);
    size.observe(element);
    // Another name, and what is beside it.
    const words = new MutationObserver(fit);
    words.observe(element, { childList: true, characterData: true, subtree: true });
    void document.fonts?.ready.then(fit);
    return () => {
      size.disconnect();
      words.disconnect();
    };
  }, []);
  return bar;
}

/** The app's name and the menus, the open file in the middle, and the search at the right. */
export function TopBar() {
  return (
    // The file is in the middle, or as near to it as the menus let it. It never asks for more room.
    <header
      ref={useRoom()}
      className="group/bar grid h-bar shrink-0 grid-cols-[minmax(max-content,1fr)_minmax(0,auto)_minmax(max-content,1fr)] items-center gap-3 bg-bar px-2 max-sm:gap-1 max-sm:px-1"
    >
      <div className="flex items-center">
        <img className="size-7 shrink-0 max-sm:hidden" src={logo} alt="" />
        <span className="ml-1.5 text-large group-data-[room~=no-wordmark]/bar:hidden">
          Everyday<b className="font-semibold text-brand">CAD</b>
        </span>
        <div className="ml-2 max-sm:ml-0">
          <Menus />
        </div>
      </div>
      <FileMenu />
      <div className="justify-self-end">
        <SearchButton />
      </div>
    </header>
  );
}
