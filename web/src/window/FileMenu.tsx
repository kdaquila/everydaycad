import { useEffect, useRef, useState } from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { commandOf } from "@/commands/commands";
import { showFile } from "@/leaving/moves";
import { Icon } from "@/pieces/Icon";
import { MenuAction } from "@/pieces/MenuAction";
import { useServer } from "@/server/store";
import { shortName } from "@/state/file";
import { recentFiles } from "@/state/recent";

import { CommandMenuItem } from "./CommandMenuItem";

function RecentFiles() {
  // As it was when the menu opened, so that nothing moves under the mouse.
  const [names] = useState(recentFiles);
  if (!names.length) return null;
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuGroup label="Recent files">
        {names.map((name) => (
          <MenuAction
            key={name}
            icon="file"
            name={shortName(name)}
            onClick={() => showFile(name)}
          />
        ))}
      </DropdownMenuGroup>
    </>
  );
}

/** The name of the open file, and whether it is saved. Click it to rename it or to open another. */
export function FileMenu() {
  const name = useServer((server) => server.name);
  const opening = useServer((server) => server.opening);
  // Saving takes a moment after every change. Only say so when something is in the way.
  const isStuck = useServer(
    ({ saved, stuck, connection }) => !saved && (stuck || connection !== "connected"),
  );
  const shown = useRef<HTMLSpanElement>(null);
  const [isCut, setIsCut] = useState(false);
  const title = name
    ? shortName(name)
    : opening
      ? `Opening ${shortName(opening)}…`
      : "No file open";

  useEffect(() => {
    document.title = name ? `${shortName(name)} - EverydayCAD` : "EverydayCAD";
  }, [name]);

  /** Only a name that doesn't fit needs a card with all of it. */
  const measure = () => {
    const text = shown.current;
    setIsCut(Boolean(text && text.scrollWidth > text.clientWidth));
  };

  return (
    <div className="flex h-bar-line w-0 min-w-full items-center gap-1 max-lg:group-has-data-news/bar:min-w-36">
      <DropdownMenu>
        <Tooltip disableHoverablePopup>
          <TooltipTrigger
            render={
              <DropdownMenuTrigger
                aria-label={name ? `File: ${title}` : title}
                className="flex h-full min-w-0 items-center gap-1 rounded-control pr-1 pl-2.5 font-semibold hover:bg-raised aria-expanded:bg-raised"
                onPointerEnter={measure}
                onFocus={measure}
              />
            }
          >
            <span ref={shown} className="truncate">
              {title}
            </span>
            <Icon name="down" />
          </TooltipTrigger>
          {isCut && (
            <TooltipContent side="bottom">
              <p className="wrap-anywhere">{title}</p>
            </TooltipContent>
          )}
        </Tooltip>
        <DropdownMenuContent sideOffset={2}>
          {name && <CommandMenuItem command={commandOf("renameFile")} />}
          {name && <DropdownMenuSeparator />}
          <CommandMenuItem command={commandOf("open")} />
          <CommandMenuItem command={commandOf("newFile")} />
          <RecentFiles />
        </DropdownMenuContent>
      </DropdownMenu>
      {name && <span className="shrink-0 text-muted">{isStuck ? "Not saved" : "Saved"}</span>}
    </div>
  );
}
