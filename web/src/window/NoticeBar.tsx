import { cn } from "cn";
import { type MouseEvent, type ReactNode, useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { showFile, takeBackNews } from "@/leaving/moves";
import { Icon } from "@/pieces/Icon";
import type { Problem } from "@/server/messages";
import { isDraft } from "@/server/drafts";
import { type Notice, type OpenClash, type OutsideNews, useServer } from "@/server/store";
import { shortName, takeMine } from "@/state/file";
import { capital, sumUp, whoMade } from "@/state/who";
import { showPanel, useWindow } from "@/state/window";
import { Said } from "@/pieces/Said";
import { lengthsNow } from "@/units/now";
import { inUnit } from "@/units/said";

/** Whether the open file is a draft, which has no history. */
const isUnsaved = () => isDraft(useServer.getState().name);

/** In the words that Python uses too, so that an agent and a person see the same. */
const inWords = ({ where, place, message }: Problem) =>
  where ? `${place ? `${place} (${where})` : where}: ${message}` : message;

const list = (problems: Problem[]) => inUnit(problems.map(inWords).join(" "), lengthsNow());

function textOfNews({ by, note, changes, earlier, warning }: OutsideNews) {
  const isYou = by.length > 0 && by.every(({ kind }) => kind === "you");
  const who = isYou
    ? `You changed this ${isUnsaved() ? "draft" : "file"} in another window`
    : `${capital(whoMade(by))} changed this file`;
  const before =
    earlier === 0 || isUnsaved()
      ? ""
      : `${earlier === 1 ? "The change" : `The ${earlier} changes`} before that ${earlier === 1 ? "is" : "are"} in the history.`;
  const told = [sumUp(changes), warning].filter(Boolean).join(" ");
  return (
    <>
      {`${who}${note ? `: “${note.replace(/\.$/, "")}”.` : "."}`}
      {told && " "}
      <Said isAboutFile text={told} />
      {before && ` ${before}`}
    </>
  );
}

function textOf(notice: Notice) {
  switch (notice.kind) {
    case "news":
      return textOfNews(notice);
    case "warning":
      return <Said isAboutFile text={notice.text} />;
    case "kept-copy":
      return `${shortName(notice.original)} couldn't be combined with yours, so both versions are kept. Yours is now in ${shortName(notice.copy)}, which is open.`;
    case "broken":
      return `Something changed this file, and it can't be opened any more. You still have the last good version here. It's saved in a copy when you change it or open another file. ${list(notice.problems)}`;
    case "removed":
      return "This file was deleted, or moved out of its folder. You still have it here. It's saved again when you change it or open another file.";
    case "no-folder":
      return `${notice.problem} What was open is still here, but changes aren't saved until the folder is back. Leave this page open to keep them.`;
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
        { name: "Undo", run: () => takeBackNews(notice) },
        ...seeBoth(notice.combined),
        ...(isUnsaved() ? [] : [{ name: "History", run: () => showPanel("history") }]),
      ];
    case "kept-copy": {
      const { original } = notice;
      return [{ name: `Open ${shortName(original)}`, run: () => showFile(original) }];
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

/**
 * Leaving a field keeps what is typed there, and that change could take this bar away before
 * the click lands. So clicking here leaves the field alone.
 */
const stay = (event: MouseEvent) => event.preventDefault();

const Actions = ({ actions, className }: { actions: Action[]; className?: string }) =>
  actions.map(({ name, run }) => (
    <Button key={name} variant="link" className={className} onMouseDown={stay} onClick={run}>
      {name}
    </Button>
  ));

interface Item {
  key: string;
  text: ReactNode;
  actions: Action[];
  /** Something to settle or to know about, rather than just news. */
  isProblem: boolean;
  /** Whether the first action can be used without reading all of it. */
  isQuick?: boolean;
  close?: () => void;
}

function clashItem(clash: OpenClash, index: number): Item {
  return {
    key: `clash ${index}`,
    isProblem: true,
    text: (
      <>
        You and {whoMade(clash.by)} changed the same thing, and it has their version for now.{" "}
        <b className="font-semibold">Yours:</b> <Said isAboutFile text={sumUp(clash.mine)} />{" "}
        <b className="font-semibold">Theirs:</b> <Said isAboutFile text={sumUp(clash.theirs)} />
      </>
    ),
    actions: [
      { name: "Use mine", run: () => takeMine(clash) },
      { name: "Keep theirs", run: () => useServer.getState().dismissClash(clash) },
      ...seeBoth(clash.combined),
    ],
  };
}

/** All there is to tell, the most pressing first. */
function useItems(): Item[] {
  const notice = useServer((server) => server.notice);
  const clashes = useServer((server) => server.clashes);
  const isOutdated = useServer((server) => server.isOutdated);
  // The notice about the folder says enough.
  const isLost = useServer(
    ({ connection, notice: news, name }) =>
      connection === "lost" && news?.kind !== "no-folder" && (!isOutdated || isDraft(name)),
  );
  /** The file that has to wait before it can open. */
  const next = useServer(({ opening, isLeaving, name, stuck, connection }) =>
    (isLeaving || opening !== name) && (stuck || connection !== "connected") ? opening : null,
  );
  const engineProblem = useServer((server) => server.engineProblem);
  const isSaved = useServer((server) => server.saved);
  const isOnlyHere = useServer((server) => isDraft(server.name));
  const items: Item[] = [];
  if (isLost)
    items.push({
      key: "lost",
      text: `The connection to EverydayCAD on this computer is lost. Trying again. ${
        isOnlyHere
          ? "Your draft is still here. Leave this page open to keep it."
          : "Your changes stay here, and are saved once it is back."
      }`,
      actions: [],
      isProblem: true,
    });
  if (isOutdated && !isSaved)
    items.push({
      key: "outdated",
      text: "EverydayCAD was updated while this page was open. Reload the page once your changes are saved.",
      actions: [],
      isProblem: true,
    });
  else if (next)
    items.push({
      key: "next",
      text: `${isDraft(next) ? "The draft" : shortName(next)} opens once ${isSaved ? "the connection is back" : "this file is saved"}.`,
      actions: [],
      isProblem: true,
    });
  if (engineProblem)
    items.push({ key: "engine", text: engineProblem, actions: [], isProblem: true });
  const clashItems = clashes.map(clashItem);
  // Their version could have something that this page doesn't know.
  items.push(...clashItems.map((item) => (isOutdated ? { ...item, actions: [] } : item)));
  if (notice) {
    const item: Item = {
      key: "notice",
      text: textOf(notice),
      actions: actionsOf(notice),
      isProblem: notice.kind !== "news",
      isQuick: notice.kind === "news",
      close: () => useServer.getState().dismissNotice(),
    };
    // A clash can wait, but not being able to save can't.
    if (["broken", "removed", "failed", "no-folder"].includes(notice.kind)) items.unshift(item);
    else items.push(item);
  }
  return items;
}

const CloseButton = ({ onClick }: { onClick: () => void }) => (
  <Button size="icon" aria-label="Close this message" onMouseDown={stay} onClick={onClick}>
    <Icon name="close" />
  </Button>
);

/** One line, which unfolds. It only ever covers the view when someone asks for that. */
function News({ items }: { items: [Item, ...Item[]] }) {
  const [isOpen, setIsOpen] = useState(false);
  const [{ text, actions, isProblem, isQuick, close }] = items;
  useEffect(() => {
    if (!isOpen) return undefined;
    // Before the sketch gets it, as Esc goes back one thing at a time.
    const fold = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // A dialog or menu that was opened after it closes first.
      if (event.target instanceof Element && event.target.closest("[role=dialog], [role=menu]"))
        return;
      event.stopPropagation();
      setIsOpen(false);
    };
    window.addEventListener("keydown", fold, { capture: true });
    return () => window.removeEventListener("keydown", fold, { capture: true });
  }, [isOpen]);
  return (
    <>
      <div
        className={cn(
          "flex h-control items-center rounded-control border-l-4 bg-raised pl-2.5 max-lg:h-bar-line",
          isProblem ? "border-warning" : "border-accent",
        )}
      >
        <p className="min-w-0 flex-1 truncate">{text}</p>
        {!isOpen && isQuick && <Actions actions={actions.slice(0, 1)} className="max-lg:hidden" />}
        <Button
          variant="link"
          aria-expanded={isOpen}
          onMouseDown={stay}
          onClick={() => setIsOpen(!isOpen)}
        >
          {isOpen ? "Less" : items.length > 1 ? `All ${items.length}` : "More"}
        </Button>
        {!isOpen && close && <CloseButton onClick={close} />}
      </div>
      {isOpen && (
        <ul className="absolute top-full right-0 z-30 mt-1 max-h-[60vh] w-full min-w-80 divide-y divide-border overflow-y-auto rounded-float bg-float px-3 py-1 shadow-float">
          {items.map((item) => (
            <li key={item.key} className="py-1.5">
              {/* It can have a command to copy, on a line of its own. */}
              <p className="wrap-anywhere whitespace-pre-line select-text">{item.text}</p>
              <div className="-mx-2.5 flex flex-wrap items-center">
                <Actions actions={item.actions} />
                {item.close && (
                  <span className="ml-auto">
                    <CloseButton onClick={item.close} />
                  </span>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/**
 * News about the open file. Unlike the message in the footer, it stays until you close it. It is in
 * the top bar, where it doesn't move the view or cover any of it while you draw.
 */
export function NoticeBar() {
  const [first, ...others] = useItems();
  return (
    <section
      aria-label="News"
      data-news={first && true}
      // In a small window, the only room is beside the name of the file, which gets shorter.
      className={cn(
        "relative",
        first &&
          "min-w-40 flex-3 self-center contain-inline-size max-lg:absolute max-lg:top-0 max-lg:right-0 max-lg:left-38",
      )}
    >
      {/* All of it, for screen readers, also what isn't unfolded. Always here, because they only
          notice changes to something that already was. */}
      <div aria-live="polite" className="sr-only">
        {[first, ...others].map((item) => item && <p key={item.key}>{item.text}</p>)}
      </div>
      {/* Folded again for whatever comes after it is closed. */}
      {first && <News items={[first, ...others]} />}
    </section>
  );
}
