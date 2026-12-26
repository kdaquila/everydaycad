import type { MouseEvent } from "react";

import { Button } from "@/components/ui/button";
import type { Problem } from "@/server/messages";
import { type Notice, useServer } from "@/server/store";
import { Icon } from "@/pieces/Icon";
import { openAnother, shortName, undo } from "@/state/file";

const list = (problems: Problem[]) =>
  problems.map(({ where, message }) => (where ? `${where}: ${message}` : message)).join(" ");

function textOf(notice: Notice) {
  switch (notice.kind) {
    case "replaced":
      return "Another program changed this file, and you see its version now. Undo brings back the one before.";
    case "kept-copy":
      return `Another program changed ${shortName(notice.original)} at the same time, so both versions are kept. Yours is now in ${shortName(notice.copy)}, which is open.`;
    case "broken":
      return `Something changed this file, and it can't be opened any more. You still have the last good version here. It's saved in a copy when you change it or open another file. ${list(notice.problems)}`;
    case "removed":
      return "This file was deleted or renamed. You still have it here. It's saved again when you change it or open another file.";
    default: {
      const what = `Couldn't ${notice.doing} ${shortName(notice.name)}.`;
      const kept = notice.doing === "save" ? " Your changes are still here." : "";
      return `${what}${kept} ${list(notice.problems)}`;
    }
  }
}

/** What can be done about it, besides going on. */
function actionOf(notice: Notice) {
  if (notice.kind === "replaced") return { name: "Undo", run: undo };
  if (notice.kind === "kept-copy") {
    const { original } = notice;
    return { name: `Open ${shortName(original)}`, run: () => openAnother(original) };
  }
  if (notice.kind === "failed" && notice.doing === "save") {
    // What is here now stays in the undo history.
    const { name } = notice;
    return {
      name: "Go back to the saved version",
      run: () => useServer.getState().open(name, { discard: true }),
    };
  }
  return undefined;
}

/**
 * Leaving a field keeps what is typed there, and that change could take this bar away before
 * the click lands. So clicking here leaves the field alone.
 */
const stay = (event: MouseEvent) => event.preventDefault();

/** News about the open file. Unlike the message in the footer, it stays until you close it. */
export function NoticeBar() {
  const notice = useServer((server) => server.notice);
  const isLost = useServer((server) => server.connection === "lost");
  /** The file that has to wait before it can open. */
  const next = useServer(({ opening, name, stuck, connection }) =>
    opening !== name && (stuck || connection !== "connected") ? opening : null,
  );
  const isSaved = useServer((server) => server.saved);
  const action = notice && actionOf(notice);
  return (
    // Always here, because screen readers only notice changes to something that already was.
    <section aria-label="News" aria-live="polite" className="shrink-0">
      {isLost && (
        <p className="border-t border-border bg-tabs px-3 py-1.5">
          The connection to EverydayCAD on this computer is lost. Trying again. Your changes stay
          here, and are saved once it is back.
        </p>
      )}
      {next && (
        <p className="border-t border-border bg-tabs px-3 py-1.5">
          {shortName(next)} opens once {isSaved ? "the connection is back" : "this file is saved"}.
        </p>
      )}
      {notice && (
        <div className="flex items-center gap-2 border-t border-border bg-tabs pl-3">
          <p className="max-h-24 min-w-0 flex-1 overflow-y-auto py-1.5 wrap-anywhere">
            {textOf(notice)}
          </p>
          {action && (
            <Button variant="link" onMouseDown={stay} onClick={action.run}>
              {action.name}
            </Button>
          )}
          <Button
            size="icon"
            aria-label="Close this message"
            onMouseDown={stay}
            onClick={() => useServer.getState().dismissNotice()}
          >
            <Icon name="close" />
          </Button>
        </div>
      )}
    </section>
  );
}
