import { cn } from "cn";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { showVersion } from "@/leaving/moves";
import { EmptyState } from "@/pieces/EmptyState";
import { Icon } from "@/pieces/Icon";
import { MenuAction } from "@/pieces/MenuAction";
import type { PastVersion, Versions } from "@/server/messages";
import { isDraft } from "@/server/drafts";
import { useServer } from "@/server/store";
import { goBackTo } from "@/state/file";
import { capital, sumUp, whoMade } from "@/state/who";
import { isShown, say, useWindow } from "@/state/window";
import { Said } from "@/pieces/Said";

const AT_ONCE = 50;

const timeOf = (time: number) =>
  new Date(time).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

function daysAgo(days: number) {
  const then = new Date();
  then.setDate(then.getDate() - days);
  return then.toDateString();
}

function dayOf(time: number) {
  const day = new Date(time);
  if (day.toDateString() === daysAgo(0)) return "Today";
  if (day.toDateString() === daysAgo(1)) return "Yesterday";
  const year = day.getFullYear() === new Date().getFullYear() ? undefined : "numeric";
  return day.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long", year });
}

const titleOf = ({ by, called }: PastVersion) =>
  called || (by.length ? capital(whoMade(by)) : "Starting point");

async function goBack({ id, time, called }: PastVersion) {
  const found = await useServer.getState().readVersion(id);
  // The date and not "Today", as the history shows this on other days as well.
  const date = new Date(time).toLocaleDateString([], { day: "numeric", month: "long" });
  const which = called ? `“${called}”` : `the version of ${date}, ${timeOf(time)}`;
  if (!found || typeof found === "string") {
    say(`This version can't be read, so nothing has changed.${found ? ` ${found}` : ""}`);
    return;
  }
  const { file, leftOut } = found;
  showVersion(file, () => {
    const isOther = goBackTo(file, `Went back to ${which}.`);
    if (isOther && leftOut) useServer.setState({ notice: { kind: "warning", text: leftOut } });
    say(isOther ? `This is ${which}. Ctrl+Z undoes that.` : `This is the same as ${which}.`);
  });
}

function NameField({ version, onDone }: { version: PastVersion; onDone: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  const keep = async (typed: string) => {
    if (typed.trim() !== (version.called ?? "")) {
      const isKept = await useServer.getState().nameVersion(version.id, typed.trim());
      if (!isKept) say("The name couldn't be saved. Try again.");
    }
    onDone();
  };
  return (
    <Input
      ref={input}
      aria-label="Name of this version"
      placeholder="Such as: Before the new hinge"
      defaultValue={version.called}
      onBlur={(event) => void keep(event.target.value)}
      onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== "Escape") return;
        event.stopPropagation();
        event.preventDefault();
        event.currentTarget.blur();
      }}
    />
  );
}

function VersionRow({ version, onNamed }: { version: PastVersion; onNamed: () => void }) {
  const [isOpen, setOpen] = useState(false);
  const [isNaming, setNaming] = useState(false);
  const { id, time, by, note, called, changes, now, unused, combined } = version;
  const title = titleOf(version);
  if (isNaming) {
    const done = () => {
      setNaming(false);
      onNamed();
    };
    return <NameField version={version} onDone={done} />;
  }
  return (
    <div className={cn("group flex rounded-control hover:bg-raised", now && "bg-raised")}>
      <button
        type="button"
        aria-expanded={isOpen}
        aria-current={now}
        className="min-w-0 flex-1 rounded-control py-1.5 pl-2 text-left"
        onClick={() => setOpen(!isOpen)}
      >
        <span className="flex items-baseline gap-2">
          <span className={cn("truncate", called && "font-semibold", unused && "text-muted")}>
            {title}
          </span>
          <span className="ml-auto shrink-0 text-small text-muted">
            {now ? "Open now" : unused ? "Not used" : timeOf(time)}
          </span>
        </span>
        <span className="block text-small wrap-anywhere text-muted">
          {isOpen ? (
            <>
              {(called || now || unused) && (
                <span className="block">
                  {by.length ? `${capital(whoMade(by))}, ` : ""}
                  {timeOf(time)}
                </span>
              )}
              {unused && (
                <span className="block">
                  This wasn&apos;t put in the file. You can still go back to it.
                </span>
              )}
              {note && <span className="mt-0.5 block">{note}</span>}
              {changes.map((line) => (
                <span key={line} className="mt-0.5 block">
                  <Said isAboutFile text={line} />
                </span>
              ))}
            </>
          ) : (
            <span className="line-clamp-2">
              {note || <Said isAboutFile text={sumUp(changes, 1)} />}
            </span>
          )}
        </span>
      </button>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={<Button size="icon" aria-label={`Options for ${title}, ${timeOf(time)}`} />}
        >
          <Icon name="more" />
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <MenuAction
            icon="undo"
            name="Go back to this version"
            whyNot={now ? "This is the version that is open." : undefined}
            onClick={() => void goBack(version)}
          />
          <MenuAction
            icon="rename"
            name={called ? "Change the name" : "Name this version"}
            help="One with a name is always kept. Of the others, only one a day stays after a few days."
            onClick={() => setNaming(true)}
          />
          {combined && (
            <MenuAction
              icon="part"
              name="See both versions"
              onClick={() => useWindow.setState({ comparing: id })}
            />
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/** The newest versions, asked for again whenever the file changes. */
function useVersions(count: number) {
  const isSeen = useWindow((state) => isShown("history", state));
  const name = useServer((server) => server.name);
  const revision = useServer((server) => server.revision);
  const connection = useServer((server) => server.connection);
  const [again, setAgain] = useState(0);
  const [answer, setAnswer] = useState<{ to: string; found: Versions | null }>();
  // A new version on disk, or a new name for one, is a reason to ask again.
  const question = JSON.stringify([name, revision, count, again]);
  useEffect(() => {
    if (!isSeen || !name || isDraft(name) || connection !== "connected") return undefined;
    let isWanted = true;
    const { listVersions } = useServer.getState();
    void listVersions(count).then((found) => isWanted && setAnswer({ to: question, found }));
    return () => {
      isWanted = false;
    };
  }, [isSeen, name, connection, count, question]);
  // Until the answer about another file is here, there is none.
  const found = answer?.found;
  return {
    answer: found && found.name !== name ? undefined : found,
    askAgain: () => setAgain(again + 1),
  };
}

/** Every version of the open file, who made it, and what it changed. */
export function HistoryPanel() {
  const [count, setCount] = useState(AT_ONCE);
  const { answer, askAgain } = useVersions(count);
  const isOpen = useServer(({ file }) => file !== null);
  const isUnsaved = useServer((server) => isDraft(server.name));
  if (!isOpen) return null;
  if (isUnsaved)
    return (
      <EmptyState title="No history yet">
        It starts when you save the draft. Until then, agents and Python can't see it either.
      </EmptyState>
    );
  if (answer === undefined) return <p className="px-3 py-2 text-muted">Looking it up…</p>;
  if (!answer) return <EmptyState title="The history can't be read">It may work later.</EmptyState>;
  if (!answer.versions.length)
    return (
      <EmptyState title="No history yet">
        From the first change on, every version is kept here, yours and those of agents.
      </EmptyState>
    );
  const days = new Map<string, PastVersion[]>();
  for (const version of answer.versions) {
    const day = dayOf(version.time);
    days.set(day, [...(days.get(day) ?? []), version]);
  }
  return (
    <div className="px-1.5 pb-3">
      {[...days].map(([day, versions]) => (
        <section key={day} aria-label={day}>
          <h3 className="px-2 pt-2 pb-1 text-small font-medium text-muted">{day}</h3>
          {versions.map((version) => (
            <VersionRow key={version.id} version={version} onNamed={askAgain} />
          ))}
        </section>
      ))}
      {answer.more && (
        <Button variant="link" onClick={() => setCount(count + AT_ONCE)}>
          Show older versions
        </Button>
      )}
    </div>
  );
}
