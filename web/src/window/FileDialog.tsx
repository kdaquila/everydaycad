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
import { startBrowsing } from "@/leaving/browsing";
import { showFile, startDraft } from "@/leaving/moves";
import { Icon } from "@/pieces/Icon";
import { TextField } from "@/pieces/fields";
import { useServer } from "@/server/store";
import { fileNameProblem, renameFile, shortName } from "@/state/file";
import { say, useWindow } from "@/state/window";

import { FolderBrowser } from "./FolderBrowser";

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
          value="New draft"
          onSelect={() => {
            close();
            startDraft();
          }}
        >
          <Icon name="plus" />
          New draft
        </CommandItem>
        <CommandItem forceMount value="Look in another folder…" onSelect={startBrowsing}>
          <Icon name="folder" />
          Look in another folder…
        </CommandItem>
      </CommandList>
    </Command>
  );
}

function RenameForm() {
  // It can get another name from someone else meanwhile, so this remembers which one it was.
  const [old] = useState(() => useServer.getState().name ?? "");
  const [name, setName] = useState(shortName(old));
  const [refused, setRefused] = useState<{ name: string; why: string }>();
  const isBusy = useRef(false);
  const files = useServer((server) => server.files) ?? [];
  const others = files.filter((file) => file !== old);
  const unusable = fileNameProblem(name, others);
  const problem = unusable ?? (refused?.name === name ? refused.why : undefined);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => form.current?.querySelector("input")?.select(), []);
  const give = () =>
    useServer.getState().name === old
      ? renameFile(name)
      : "This file has another name since. Close this, and start again.";
  const submit = async () => {
    // What was in the way can be over by now, so a name that was refused can be tried again.
    if (unusable) say(unusable);
    if (unusable || isBusy.current) return;
    isBusy.current = true;
    const why = await give();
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
        Rename file
      </Button>
    </form>
  );
}

const TITLES = {
  open: "Open file",
  rename: "Rename file",
  elsewhere: "Open from another folder",
  save: "Save draft",
  saveAs: "Save as",
  picture: "Save picture",
};

/** Opens a file from the folder or from another one, saves a draft, a copy or a picture, or gives the open file another name. */
export function FileDialog() {
  const dialog = useWindow((state) => state.fileDialog);
  const isBrowser = dialog !== undefined && dialog !== "open" && dialog !== "rename";
  return (
    <CommandDialog
      title={TITLES[dialog ?? "open"]}
      isWide={isBrowser}
      open={dialog !== undefined}
      onOpenChange={(isOpen) => !isOpen && close()}
    >
      {dialog === "rename" && <RenameForm />}
      {dialog === "open" && <FileList />}
      {isBrowser && <FolderBrowser key={dialog} />}
    </CommandDialog>
  );
}
