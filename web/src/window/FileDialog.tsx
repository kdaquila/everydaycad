import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { openTyped, pickElsewhere } from "@/leaving/folders";
import { makeFile, showFile } from "@/leaving/moves";
import { Icon } from "@/pieces/Icon";
import { TextField } from "@/pieces/fields";
import { useServer } from "@/server/store";
import { fileNameProblem, renameFile, shortName } from "@/state/file";
import { say, useWindow } from "@/state/window";

const close = () => useWindow.setState({ fileDialog: undefined });

function FileList() {
  const answer = useServer((server) => server.files);
  const files = answer ?? [];
  const current = useServer((server) => server.name);
  const path = useServer((server) => server.folderPath);
  return (
    <Command label="Open file" loop>
      <CommandInput placeholder="Search files" />
      {path && <p className="px-2.5 pt-2 text-small wrap-anywhere text-muted">In {path}</p>}
      <CommandList>
        <CommandEmpty>
          {!answer && "Looking for files…"}
          {answer &&
            (files.length ? "No file has that name." : "There are no files in this folder yet.")}
        </CommandEmpty>
        {files.map((name) => (
          <CommandItem
            key={name}
            value={name}
            onSelect={() => {
              close();
              showFile(name);
            }}
          >
            <Icon name="file" />
            <span className="truncate">{shortName(name)}</span>
            {name === current && <span className="ml-auto text-small">Open now</span>}
          </CommandItem>
        ))}
        <CommandItem
          forceMount
          value="New file…"
          onSelect={() => useWindow.setState({ fileDialog: "new" })}
        >
          <Icon name="plus" />
          New file…
        </CommandItem>
        <CommandItem
          forceMount
          value="Look in another folder…"
          onSelect={() => void pickElsewhere()}
        >
          <Icon name="folder" />
          Look in another folder…
        </CommandItem>
      </CommandList>
    </Command>
  );
}

/** Asks for a name. `give` can still give back why the file can't have it. */
function NameForm({
  old,
  action,
  give,
}: {
  old?: string;
  action: string;
  give: (name: string) => string | undefined | Promise<string | undefined>;
}) {
  const [name, setName] = useState(old ? shortName(old) : "");
  const [refused, setRefused] = useState<{ name: string; why: string }>();
  const isBusy = useRef(false);
  const unusable = fileNameProblem(name, old);
  const problem = unusable ?? (refused?.name === name ? refused.why : undefined);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => form.current?.querySelector("input")?.select(), []);
  const submit = async () => {
    // What was in the way can be over by now, so a name that was refused can be tried again.
    if (unusable) say(unusable);
    if (unusable || isBusy.current) return;
    isBusy.current = true;
    const why = await give(name);
    isBusy.current = false;
    // Esc may have closed it, and another window can be open by now.
    if (form.current && why) setRefused({ name, why });
    else if (form.current) close();
    else if (why) say(why);
  };
  return (
    <form
      ref={form}
      className="flex flex-col gap-2.5 p-1"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <TextField
        label="File name"
        value={name}
        problem={name ? problem : undefined}
        onChange={setName}
      />
      <Button type="submit" variant="link" className="self-end" aria-disabled={Boolean(unusable)}>
        {action}
      </Button>
    </form>
  );
}

function RenameForm() {
  // It can get another name from someone else meanwhile, so this remembers which one it was.
  const [old] = useState(() => useServer.getState().name ?? undefined);
  const give = (name: string) =>
    useServer.getState().name === old
      ? renameFile(name)
      : "This file has another name since. Close this, and start again.";
  return <NameForm old={old} action="Rename file" give={give} />;
}

const makeNew = (name: string) => {
  close(); // It can ask about something unfinished first.
  makeFile(name);
  return undefined;
};

/** Only on a computer without a window to pick a file in, such as a Linux without a desktop. */
function PathForm() {
  const [path, setPath] = useState("");
  const [problem, setProblem] = useState<string>();
  const submit = async () => {
    const why = path.trim() ? await openTyped(path) : "Type where the file is.";
    if (why) setProblem(why);
    else close();
  };
  return (
    <form
      className="flex flex-col gap-2.5 p-1"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <p className="text-muted">
        This computer has no window to pick a file in, so type where it is. A folder is fine too.
      </p>
      <TextField
        label="File or folder"
        value={path}
        problem={problem}
        onChange={(now) => {
          setPath(now);
          setProblem(undefined);
        }}
      />
      <Button type="submit" variant="link" className="self-end">
        Open
      </Button>
    </form>
  );
}

const TITLES = {
  open: "Open file",
  new: "New file",
  rename: "Rename file",
  elsewhere: "Open from another folder",
};

/** Opens a file from the folder or from another one, makes a new one, or gives the open one another name. */
export function FileDialog() {
  const dialog = useWindow((state) => state.fileDialog);
  return (
    <CommandDialog
      title={TITLES[dialog ?? "open"]}
      open={dialog !== undefined}
      onOpenChange={(isOpen) => !isOpen && close()}
    >
      {dialog === "new" && <NameForm action="Create file" give={makeNew} />}
      {dialog === "rename" && <RenameForm />}
      {dialog === "open" && <FileList />}
      {dialog === "elsewhere" && <PathForm />}
    </CommandDialog>
  );
}
