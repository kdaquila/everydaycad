import { useEffect, useRef } from "react";

import { commandOf, runCommand } from "@/commands/commands";
import { Button } from "@/components/ui/button";
import { showFile } from "@/leaving/moves";
import { Icon } from "@/pieces/Icon";
import { ListRow } from "@/pieces/ListRow";
import { useServer } from "@/server/store";
import { shortName } from "@/state/file";
import { useWindow } from "@/state/window";

function Offer() {
  const files = useServer((state) => state.files);
  const folder = useServer((state) => state.folderName);
  const newFile = commandOf("newFile");
  const elsewhere = commandOf("openElsewhere");
  const button = useRef<HTMLButtonElement>(null);
  const isAsking = useWindow((state) => state.fileDialog !== undefined);
  // Enter makes the first file, and Tab goes on to the others. Also after Esc in a file window, which
  // can still have the keyboard while it closes.
  useEffect(() => {
    const at = document.activeElement;
    if (!isAsking && (at === document.body || at?.closest("[role=dialog]")))
      button.current?.focus();
  }, [isAsking]);
  return (
    <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-2">
      <section
        aria-label="Start"
        className="pointer-events-auto flex max-h-[min(100%,--spacing(96))] w-72 max-w-full flex-col rounded-float bg-float p-2 shadow-float"
      >
        <Button
          ref={button}
          variant="main"
          className="h-tool w-full"
          onClick={() => runCommand(newFile)}
        >
          <Icon name={newFile.icon} />
          {newFile.name}
        </Button>
        {files?.length ? (
          <>
            <h2 className="truncate px-2 pt-3 pb-1 text-small text-muted">
              Files in {folder ?? "this folder"}
            </h2>
            <ul className="min-h-0 overflow-y-auto">
              {files.map((name) => (
                <li key={name}>
                  <ListRow icon="file" name={shortName(name)} onClick={() => showFile(name)} />
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p className="px-2 pt-3 pb-1 text-center text-small text-muted">
            {files ? `There are no files in ${folder ?? "this folder"} yet.` : "Looking for files…"}
          </p>
        )}
        <Button className="mt-1.5 h-tool w-full shrink-0" onClick={() => runCommand(elsewhere)}>
          <Icon name={elsewhere.icon} />
          {elsewhere.name}
        </Button>
      </section>
    </div>
  );
}

/** In the middle of the view while no file is open: a new one, or one that is there. */
export function StartOffer() {
  const isNeeded = useServer(({ file, opening }) => file === null && opening === null);
  return isNeeded && <Offer />;
}
