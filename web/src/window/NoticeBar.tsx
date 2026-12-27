import { cn } from "cn";
import type { MouseEvent, ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Icon } from "@/pieces/Icon";
import type { Problem } from "@/server/messages";
import { type Notice, type OpenClash, type OutsideNews, useServer } from "@/server/store";
import { openAnother, shortName, undoNews, takeMine } from "@/state/file";
import { capital, sumUp, whoMade } from "@/state/who";
import { say, showHistory, useWindow } from "@/state/window";

const list = (problems: Problem[]) =>
  problems.map(({ where, message }) => (where ? `${where}: ${message}` : message)).join(" ");

function textOfNews({ by, note, changes, earlier, warning }: OutsideNews) {
  const isYou = by.length > 0 && by.every(({ kind }) => kind === "you");
  const who = isYou
    ? "You changed this file in another window"
    : `${capital(whoMade(by))} changed this file`;
  const before =
    earlier === 0
      ? ""
      : `${earlier === 1 ? "The change" : `The ${earlier} changes`} before that ${earlier === 1 ? "is" : "are"} in the history.`;
  return [
    `${who}${note ? `: “${note.replace(/\.$/, "")}”.` : "."}`,
    sumUp(changes),
    warning,
    before,
  ]
    .filter(Boolean)
    .join(" ");
}

function textOf(notice: Notice) {
  switch (notice.kind) {
    case "news":
      return textOfNews(notice);
    case "warning":
      return notice.text;
    case "kept-copy":
      return `${shortName(notice.original)} couldn't be combined with yours, so both versions are kept. Yours is now in ${shortName(notice.copy)}, which is open.`;
    case "broken":
      return `Something changed this file, and it can't be opened any more. You still have the last good version here. It's saved in a copy when you change it or open another file. ${list(notice.problems)}`;
    case "removed":
      return "This file was deleted, or moved out of its folder. You still have it here. It's saved again when you change it or open another file.";
    case "elsewhere":
      return "EverydayCAD was started again for another folder, and this file isn't in it. You still have it here, but changes aren't saved. Start it for the old folder to go on, or open another file.";
    default: {
      const what = `Couldn't ${notice.doing} ${shortName(notice.name)}.`;
      const kept = notice.doing === "save" ? " Your changes are still here." : "";
      return `${what}${kept} ${list(notice.problems)}`;
    }
  }
}

interface Action {
  name: string;
  run: () => void;
}

const seeBoth = (comparing?: string): Action[] =>
  comparing ? [{ name: "See both versions", run: () => useWindow.setState({ comparing }) }] : [];

/** What can be done about it, besides going on. */
function actionsOf(notice: Notice): Action[] {
  switch (notice.kind) {
    case "news":
      return [
        { name: "Undo", run: () => say(undoNews(notice)) },
        ...seeBoth(notice.combined),
        { name: "History", run: showHistory },
      ];
    case "kept-copy": {
      const { original } = notice;
      return [{ name: `Open ${shortName(original)}`, run: () => openAnother(original) }];
    }
    case "failed": {
      if (notice.doing !== "save") return [];
      // What is here now stays in the undo history.
      const { name } = notice;
      const run = () => useServer.getState().open(name, { discard: true });
      return [{ name: "Go back to the saved version", run }];
    }
    default:
      return [];
  }
}

const card =
  "pointer-events-auto shrink-0 rounded-float border-l-4 border-accent bg-float py-1.5 pr-1.5 pl-3 shadow-float";

/**
 * Leaving a field keeps what is typed there, and that change could take this bar away before
 * the click lands. So clicking here leaves the field alone.
 */
const stay = (event: MouseEvent) => event.preventDefault();

function Row({
  actions,
  end,
  children,
}: {
  actions: Action[];
  end?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className={cn(card, "flex flex-wrap items-center justify-end")}>
      <p className="max-h-24 min-w-0 flex-1 basis-80 overflow-y-auto pr-2 wrap-anywhere">
        {children}
      </p>
      {actions.map(({ name, run }) => (
        <Button key={name} variant="link" onMouseDown={stay} onClick={run}>
          {name}
        </Button>
      ))}
      {end}
    </div>
  );
}

function ClashRow({ clash }: { clash: OpenClash }) {
  const who = whoMade(clash.by);
  const actions = [
    { name: "Use mine", run: () => takeMine(clash) },
    { name: "Keep theirs", run: () => useServer.getState().dismissClash(clash) },
    ...seeBoth(clash.combined),
  ];
  return (
    <Row actions={actions}>
      You and {who} changed the same thing, and the file has their version for now.{" "}
      <b className="font-semibold">Yours:</b> {sumUp(clash.mine)}{" "}
      <b className="font-semibold">Theirs:</b> {sumUp(clash.theirs)}
    </Row>
  );
}

/**
 * News about the open file. Unlike the message in the footer, it stays until you close it. It lies
 * over the bottom of the view, so that nothing moves under the mouse when it comes or goes.
 */
export function NoticeBar() {
  const notice = useServer((server) => server.notice);
  const clashes = useServer((server) => server.clashes);
  const isLost = useServer((server) => server.connection === "lost");
  /** The file that has to wait before it can open. */
  const next = useServer(({ opening, name, stuck, connection }) =>
    opening !== name && (stuck || connection !== "connected") ? opening : null,
  );
  const isSaved = useServer((server) => server.saved);
  return (
    // Always here, because screen readers only notice changes to something that already was.
    <section
      aria-label="News"
      aria-live="polite"
      className="flex max-h-[40vh] w-full max-w-3xl flex-col gap-2 overflow-y-auto"
    >
      {isLost && (
        <p className={card}>
          The connection to EverydayCAD on this computer is lost. Trying again. Your changes stay
          here, and are saved once it is back.
        </p>
      )}
      {next && (
        <p className={card}>
          {shortName(next)} opens once {isSaved ? "the connection is back" : "this file is saved"}.
        </p>
      )}
      {clashes.map((clash, index) => (
        <ClashRow key={index} clash={clash} />
      ))}
      {notice && (
        <Row
          actions={actionsOf(notice)}
          end={
            <Button
              size="icon"
              aria-label="Close this message"
              onMouseDown={stay}
              onClick={() => useServer.getState().dismissNotice()}
            >
              <Icon name="close" />
            </Button>
          }
        >
          {textOf(notice)}
        </Row>
      )}
    </section>
  );
}
