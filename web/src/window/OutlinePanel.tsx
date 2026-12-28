import { commandOf, runCommand } from "@/commands/commands";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/pieces/EmptyState";
import { Icon } from "@/pieces/Icon";
import { useServer } from "@/server/store";

import { DocumentPicker } from "./DocumentPicker";
import { PartsList } from "./PartsList";

/** How to begin. Nothing about that is over the view, so people can look around first. */
function NoFile() {
  const isOpening = useServer(({ opening }) => opening !== null);
  return (
    <>
      <EmptyState title="No file open">Open one to see its parts and steps.</EmptyState>
      {!isOpening && (
        <div className="flex flex-col items-start px-1">
          {[commandOf("newFile"), commandOf("open")].map((command) => (
            <Button key={command.id} onClick={() => runCommand(command)}>
              <Icon name={command.icon} />
              {command.name}
            </Button>
          ))}
        </div>
      )}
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
