import { useEffect, useRef } from "react";

import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  browseTo,
  browseUp,
  callIt,
  chooseKind,
  isFileHere,
  kindNow,
  openLine,
  openThisFolder,
  openTyped,
  saveHere,
  useBrowsing,
  whyNotCalled,
} from "@/leaving/browsing";
import { isPath, pathOf } from "@/leaving/folders";
import { kindName } from "@/leaving/pictures";
import { Input } from "@/components/ui/input";
import { Icon } from "@/pieces/Icon";
import { useSaving } from "@/state/askToSave";
import { shortName } from "@/state/file";
import { useWindow } from "@/state/window";

/** The list takes Enter and the arrows from everything around it, so these keep them. */
const keepKeys = (event: React.KeyboardEvent) => {
  if (event.key !== "Escape") event.stopPropagation();
};
const OwnButton = (props: React.ComponentProps<typeof Button>) => (
  <Button {...props} onKeyDown={keepKeys} />
);

function PlaceButtons({ go }: { go: (path: string) => void }) {
  const places = useBrowsing((state) => state.places);
  const groups = [
    { title: "Places", icon: "home", list: places.usual },
    { title: "Recent folders", icon: "folder", list: places.recent },
  ] as const;
  return (
    <nav
      aria-label="Quick ways to go"
      className="flex shrink-0 flex-col gap-2 overflow-y-auto max-sm:max-h-28 sm:w-44"
    >
      {groups.map(
        ({ title, icon, list }) =>
          list.length > 0 && (
            <div key={title}>
              <h2 className="px-2 py-1 text-small text-muted">{title}</h2>
              <ul className="max-sm:flex max-sm:flex-wrap">
                {list.map(({ name, path }) => (
                  <li key={path} className="min-w-0">
                    <OwnButton
                      className="h-tool w-full justify-start gap-2 px-2"
                      title={path}
                      onClick={() => go(path)}
                    >
                      <Icon name={icon} />
                      <span className="truncate">{name}</span>
                    </OwnButton>
                  </li>
                ))}
              </ul>
            </div>
          ),
      )}
    </nav>
  );
}

const matches = (name: string, text: string) => name.toLowerCase().includes(text.toLowerCase());

/** What is in the folder, or what a path leads to that someone types. */
function Lines({ goOn }: { goOn: (go: () => void) => void }) {
  const { listing, lines, text, called, toSave } = useBrowsing();
  const isSaving = called !== undefined;
  if (isPath(text)) {
    const path = pathOf(text);
    return (
      <CommandItem value="typed" onSelect={() => goOn(() => openTyped(path))}>
        <Icon name={isFileHere(path) ? (toSave ? "picture" : "file") : "folder"} />
        <span className="truncate">
          {isFileHere(path) && !isSaving ? "Open" : "Go to"} {path}
        </span>
      </CommandItem>
    );
  }
  const shown = lines
    .map((line) => ({ line, name: line.isFolder || toSave ? line.name : shortName(line.name) }))
    .filter(({ name }) => matches(name, text.trim()));
  return (
    <>
      {shown.map(({ line, name }) => (
        <CommandItem key={line.id} value={line.id} onSelect={() => goOn(() => openLine(line))}>
          <Icon name={line.isFolder ? "folder" : toSave ? "picture" : "file"} />
          <span className="truncate">{name}</span>
        </CommandItem>
      ))}
      {listing && (
        <CommandEmpty>
          {lines.length
            ? "Nothing here has that name."
            : `There are no folders or ${toSave ? "pictures" : "EverydayCAD files"} in here.`}
        </CommandEmpty>
      )}
    </>
  );
}

/** The type of a picture. */
function KindChoice() {
  const { toSave } = useBrowsing();
  const kind = useBrowsing(kindNow);
  if (!toSave) return null;
  return (
    <select
      aria-label="Type"
      className="h-control rounded-control border border-border bg-input px-1.5 text-text"
      value={kind}
      onKeyDown={keepKeys}
      onChange={({ target }) => {
        const chosen = toSave.kinds.find((each) => each === target.value);
        if (chosen) chooseKind(chosen);
      }}
    >
      {toSave.kinds.map((each) => (
        <option key={each} value={each}>
          {kindName(each)}
        </option>
      ))}
    </select>
  );
}

/** The name for the draft, the copy or the picture, and the button that makes a file of it in the folder that is shown. */
function SaveRow() {
  const { called = "", listing, busy, isUntouched } = useBrowsing();
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  // The name of a picture is only there after a moment, and is another one in another folder.
  const offered = isUntouched ? called : undefined;
  useEffect(() => {
    if (offered && document.activeElement === input.current) input.current?.select();
  }, [offered]);
  return (
    <form
      className="flex shrink-0 items-center gap-2 max-sm:w-full"
      onSubmit={(event) => {
        event.preventDefault();
        void saveHere();
      }}
    >
      <label htmlFor="draft-name" className="text-muted">
        File name
      </label>
      <Input
        id="draft-name"
        ref={input}
        onKeyDown={keepKeys}
        className="w-56 max-sm:w-full"
        value={called}
        onChange={(event) => callIt(event.target.value)}
      />
      <KindChoice />
      <OwnButton
        type="submit"
        variant="main"
        aria-disabled={!listing || Boolean(busy) || Boolean(whyNotCalled())}
      >
        Save
      </OwnButton>
    </form>
  );
}

/** Goes through the folders of this computer, to open a file, to work in one, or to save a draft, a copy or a picture. */
export function FolderBrowser() {
  const { listing, text, chosen, problem, busy, called, isUntouched, toSave } = useBrowsing();
  const why = useSaving((state) => state.why);
  const isCopy = useWindow((state) => state.fileDialog === "saveAs");
  const isSaving = called !== undefined;
  // As soon as it is typed, but not before anyone has typed something.
  const wrong = problem ?? (called && !isUntouched ? whyNotCalled() : undefined);
  const input = useRef<HTMLInputElement>(null);
  /** After a click, the keyboard goes on in the list. */
  const goOn = (go: () => void) => {
    go();
    input.current?.focus();
  };
  return (
    <Command
      label={
        toSave
          ? "Save picture"
          : isCopy
            ? "Save as"
            : isSaving
              ? "Save draft"
              : "Open from another folder"
      }
      loop
      shouldFilter={false}
      value={chosen}
      onValueChange={(now) => useBrowsing.setState({ chosen: now })}
      className="flex max-h-[min(--spacing(130),75vh)] flex-col"
    >
      {isSaving && (
        <p className="px-2.5 pt-1 pb-2">
          {toSave
            ? "Pick a folder and a name. All of the picture is saved, in full size, as it was when this window opened."
            : isCopy
              ? "Pick a folder or another name for the copy. You go on in the copy, and the file that is open now stays as it is."
              : (why ??
                "Pick a folder and a name. From then on it saves by itself, and agents and Python can work on it too.")}
        </p>
      )}
      <CommandInput
        ref={input}
        placeholder="Search here, or paste a path"
        value={text}
        onValueChange={(now) => useBrowsing.setState({ text: now, problem: undefined })}
        onKeyDown={(event) => {
          if (event.key !== "Backspace" || text || event.repeat) return;
          event.preventDefault();
          browseUp();
        }}
      />
      <div className="mt-1.5 flex min-h-0 flex-1 gap-2 max-sm:flex-col">
        <PlaceButtons go={(path) => goOn(() => void browseTo(path))} />
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="flex items-center gap-1">
            <OwnButton
              size="icon"
              aria-label="Up one folder"
              aria-disabled={!listing?.up}
              onClick={() => goOn(browseUp)}
            >
              <Icon name="up" />
            </OwnButton>
            <p className="min-w-0 text-small wrap-anywhere text-muted">{listing?.path}</p>
          </div>
          <CommandList className="mt-1 h-72 min-h-24 shrink scroll-py-1 overflow-y-auto outline-none">
            <Lines goOn={goOn} />
          </CommandList>
          {listing?.isCut && (
            <p className="px-2.5 pt-1 text-small text-muted">
              There is more in this folder than fits here. Type a path to get to the rest.
            </p>
          )}
        </div>
      </div>
      <div className="flex items-center gap-2 pt-2 max-sm:flex-wrap">
        <output className="min-w-0 flex-1 px-2 wrap-anywhere">
          {wrong ?? (busy && <span className="text-muted">{busy}</span>)}
        </output>
        {isSaving ? (
          <SaveRow />
        ) : (
          <OwnButton
            variant="link"
            className="shrink-0"
            aria-disabled={!listing}
            onClick={openThisFolder}
          >
            Work in this folder
          </OwnButton>
        )}
      </div>
    </Command>
  );
}
