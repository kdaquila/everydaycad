import { useState } from "react";

import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { type Command as AppCommand, commands, runCommand } from "@/commands/commands";
import { searchCommands } from "@/commands/search";
import { Icon } from "@/pieces/Icon";
import { useWindow } from "@/state/window";

import { useCommandState } from "./useCommandState";

const setSearching = (searching: boolean) => useWindow.setState({ searching });

function Result({ command }: { command: AppCommand }) {
  const { whyNot } = useCommandState(command);
  return (
    <CommandItem
      value={command.id}
      data-unavailable={whyNot ? "" : undefined}
      onSelect={() => {
        setSearching(false);
        runCommand(command);
      }}
    >
      <Icon name={command.icon} />
      <span className="shrink-0">{command.name}</span>
      <span className="truncate text-small text-muted group-data-[selected=true]:text-current">
        {whyNot ?? command.under ?? command.menu ?? command.where}
      </span>
      <span className="ml-auto text-small text-muted group-data-[selected=true]:text-current">
        {command.keys?.[0]}
      </span>
    </CommandItem>
  );
}

function Search() {
  const [typed, setTyped] = useState("");
  const [picked, setPicked] = useState(commands[0]?.id);
  return (
    <Command
      label="Search actions"
      shouldFilter={false}
      loop
      value={picked}
      onValueChange={setPicked}
    >
      <CommandInput
        placeholder="Search actions"
        value={typed}
        onValueChange={(now) => {
          setTyped(now);
          setPicked(searchCommands(now)[0]?.id);
        }}
      />
      <CommandList>
        <CommandEmpty>No action has that name.</CommandEmpty>
        {searchCommands(typed).map((command) => (
          <Result key={command.id} command={command} />
        ))}
      </CommandList>
    </Command>
  );
}

export function CommandSearch() {
  const isOpen = useWindow((state) => state.searching);
  return (
    <CommandDialog title="Search actions" open={isOpen} onOpenChange={setSearching}>
      <Search />
    </CommandDialog>
  );
}
