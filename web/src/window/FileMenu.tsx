import { useEffect, useRef, useState } from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { commandOf, runCommand } from "@/commands/commands";
import { Button } from "@/components/ui/button";
import { openRecent } from "@/leaving/folders";
import { Icon } from "@/pieces/Icon";
import { MenuAction } from "@/pieces/MenuAction";
import { isDraft } from "@/server/drafts";
import { useServer } from "@/server/store";
import { hasUnsavedDraft, shortName } from "@/state/file";
import { recentFiles } from "@/state/recent";

import { CommandMenuItem } from "./CommandMenuItem";

function RecentFiles() {
  // As it was when the menu opened, so that nothing moves under the mouse.
  const [files] = useState(recentFiles);
  if (!files.length) return null;
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuGroup label="Recent files">
        {files.map((file) => (
          <MenuAction
            key={`${file.folder} ${file.name}`}
            icon="file"
            name={shortName(file.name)}
            detail={file.called}
            onClick={() => void openRecent(file)}
          />
        ))}
      </DropdownMenuGroup>
    </>
  );
}

const Path = ({ path }: { path: string }) => (
  <span className="block max-w-80 wrap-anywhere">In {path}</span>
);

/** Stands out once there is work that would be lost. */
function SaveDraft() {
  const hasWork = useServer(hasUnsavedDraft);
  return (
    <Button
      variant={hasWork ? "main" : "link"}
      className="ml-1 h-5 px-2"
      onClick={() => runCommand(commandOf("save"))}
    >
      Save
    </Button>
  );
}

/** The names of the open file and its folder, and whether it is saved. Click it to rename it or to open another. */
export function FileMenu() {
  const name = useServer((server) => server.name);
  const opening = useServer((server) => server.opening);
  const folder = useServer((server) => server.folderName);
  const path = useServer((server) => server.folderPath);
  // Saving takes a moment after every change. Only say so when something is in the way.
  const isStuck = useServer(
    ({ saved, stuck, connection }) => !saved && (stuck || connection !== "connected"),
  );
  const inFolder = folder ? `, in the folder ${folder}` : "";
  const shown = useRef<HTMLSpanElement>(null);
  const [isCut, setIsCut] = useState(false);
  const isUnsaved = isDraft(name);
  const title = isUnsaved
    ? "Unsaved draft"
    : name
      ? shortName(name)
      : opening && !isDraft(opening)
        ? `Opening ${shortName(opening)}…`
        : "Opening…";

  useEffect(() => {
    // The usual folder is called EverydayCAD too. Once is enough.
    const parts = isDraft(name) ? ["Unsaved draft"] : name ? [shortName(name), folder ?? ""] : [];
    document.title = [...new Set([...parts, "EverydayCAD"])].filter(Boolean).join(" - ");
  }, [name, folder]);

  /** Only a name that doesn't fit needs a card with all of it. */
  const measure = () => {
    const text = shown.current;
    setIsCut(Boolean(text && text.scrollWidth > text.clientWidth));
  };

  return (
    <div className="flex h-bar-line max-w-full min-w-0 items-center gap-1">
      <DropdownMenu>
        <Tooltip disableHoverablePopup>
          <TooltipTrigger
            render={
              <DropdownMenuTrigger
                aria-label={isUnsaved ? title : `${name ? `File: ${title}` : title}${inFolder}`}
                className="flex h-full min-w-0 items-center gap-1 rounded-control pr-1 pl-2.5 font-semibold hover:bg-raised aria-expanded:bg-raised"
                onPointerEnter={measure}
                onFocus={measure}
              />
            }
          >
            {/* Which folder is open. In a small window, only the menu has room to say it. */}
            {folder && !isUnsaved && (
              <span className="flex min-w-0 shrink-9 font-normal text-muted max-sm:hidden">
                <span className="max-w-50 truncate">{folder}</span>
                <span className="pl-1">/</span>
              </span>
            )}
            <span ref={shown} className="min-w-0 truncate">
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
          {name && <CommandMenuItem command={commandOf(isUnsaved ? "save" : "renameFile")} />}
          {name && <DropdownMenuSeparator />}
          <DropdownMenuGroup label={path ? <Path path={path} /> : undefined}>
            <CommandMenuItem command={commandOf("open")} />
            <CommandMenuItem command={commandOf("newFile")} />
            <CommandMenuItem command={commandOf("openElsewhere")} />
          </DropdownMenuGroup>
          <RecentFiles />
        </DropdownMenuContent>
      </DropdownMenu>
      {isUnsaved && <SaveDraft />}
      {name && !isUnsaved && (
        <span className="shrink-0 text-muted">{isStuck ? "Not saved" : "Saved"}</span>
      )}
    </div>
  );
}
