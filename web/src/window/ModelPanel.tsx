import { Button } from "@/components/ui/button";
import { commandOf, runCommand } from "@/commands/commands";
import { EmptyState } from "@/pieces/EmptyState";
import { Icon } from "@/pieces/Icon";
import { useServer } from "@/server/store";

import { useCurrentDocument } from "@/state/file";

import { DocumentPicker } from "./DocumentPicker";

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

/** The open document, with its parts and their steps once there are any. */
export function ModelPanel() {
  const isOpen = useServer(({ file }) => file !== null);
  const parts = useCurrentDocument()?.parts.length;
  if (!isOpen) return <NoFile />;
  return (
    <>
      <DocumentPicker />
      <EmptyState title={parts ? `${parts} ${parts === 1 ? "part" : "parts"}` : "No parts yet"}>
        Parts and the steps that make them will be listed here.
      </EmptyState>
    </>
  );
}
