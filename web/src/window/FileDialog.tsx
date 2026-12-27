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
import { makeFile, showFile } from "@/leaving/moves";
import { Icon } from "@/pieces/Icon";
import { TextField } from "@/pieces/fields";
import { useServer } from "@/server/store";
import { fileNameProblem, shortName } from "@/state/file";
import { say, useWindow } from "@/state/window";

const close = () => useWindow.setState({ fileDialog: undefined });

function FileList() {
  const answer = useServer((server) => server.files);
  const files = answer ?? [];
  const current = useServer((server) => server.name);
  return (
    <Command label="Open file" loop>
      <CommandInput placeholder="Search files" />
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
      </CommandList>
    </Command>
  );
}

function NewFile() {
  const [name, setName] = useState("");
  const problem = fileNameProblem(name);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => form.current?.querySelector("input")?.focus(), []);
  return (
    <form
      ref={form}
      className="flex flex-col gap-2.5 p-1"
      onSubmit={(event) => {
        event.preventDefault();
        if (problem) {
          say(problem);
          return;
        }
        close();
        makeFile(name);
      }}
    >
      <TextField
        label="File name"
        value={name}
        problem={name ? problem : undefined}
        onChange={setName}
      />
      <Button type="submit" variant="link" className="self-end" aria-disabled={Boolean(problem)}>
        Create file
      </Button>
    </form>
  );
}

/** Opens a file from the folder, or makes a new one. */
export function FileDialog() {
  const dialog = useWindow((state) => state.fileDialog);
  return (
    <CommandDialog
      title={dialog === "new" ? "New file" : "Open file"}
      open={dialog !== undefined}
      onOpenChange={(isOpen) => !isOpen && close()}
    >
      {dialog === "new" ? <NewFile /> : <FileList />}
    </CommandDialog>
  );
}
