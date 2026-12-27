import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { CommandDialog } from "@/components/ui/command";
import { TextField } from "@/pieces/fields";
import {
  layoutNameProblem,
  pickedLayout,
  renameLayout,
  saveLayout,
  stopNaming,
  useLayouts,
} from "@/state/layouts";
import { say } from "@/state/window";

function NameForm({ isNew }: { isNew: boolean }) {
  // Another window can delete it meanwhile, so this remembers which one it is about.
  const [old] = useState(() => (isNew ? undefined : pickedLayout().name));
  const [name, setName] = useState(old ?? "");
  const problem = layoutNameProblem(name, old);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => form.current?.querySelector("input")?.select(), []);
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
        if (old) renameLayout(old, name);
        else saveLayout(name);
        stopNaming();
      }}
    >
      <TextField
        label="Name"
        placeholder="Such as Materials"
        maxLength={30}
        value={name}
        problem={name ? problem : undefined}
        onChange={setName}
      />
      <Button type="submit" variant="link" className="self-end" aria-disabled={Boolean(problem)}>
        {isNew ? "Save layout" : "Rename layout"}
      </Button>
    </form>
  );
}

/** Asks what to call a layout. */
export function LayoutDialog() {
  const naming = useLayouts((state) => state.naming);
  return (
    <CommandDialog
      title={naming === "rename" ? "Rename layout" : "Save layout"}
      open={naming !== undefined}
      onOpenChange={(isOpen) => !isOpen && stopNaming()}
    >
      <NameForm isNew={naming !== "rename"} />
    </CommandDialog>
  );
}
