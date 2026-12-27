import { Button } from "@/components/ui/button";
import { commandOf, runCommand } from "@/commands/commands";
import { EmptyState } from "@/pieces/EmptyState";
import { Icon } from "@/pieces/Icon";
import { useServer } from "@/server/store";

import { DocumentPicker } from "./DocumentPicker";
import { PartsList } from "./PartsList";

function NoFile() {
  return (
    <>
      <EmptyState title="No file open">Open one from the folder, or make a new one.</EmptyState>
      {(["open", "newFile"] as const).map((id) => {
        const command = commandOf(id);
        return (
          <Button
            key={id}
            variant="link"
            className="flex w-full justify-start px-3"
            onClick={() => runCommand(command)}
          >
            <Icon name={command.icon} />
            {command.name}
          </Button>
        );
      })}
    </>
  );
}

/** The open document, with its parts and their steps. */
export function OutlinePanel() {
  const isOpen = useServer(({ file }) => file !== null);
  if (!isOpen) return <NoFile />;
  return (
    <>
      <DocumentPicker />
      <PartsList />
    </>
  );
}
