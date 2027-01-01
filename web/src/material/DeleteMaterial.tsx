import { Button } from "@/components/ui/button";
import { AskDialog } from "@/components/ui/dialog";
import { Icon } from "@/pieces/Icon";
import { useServer } from "@/server/store";
import { removeMaterial, useCurrentDocument } from "@/state/file";
import { ownMaterial, partsWith } from "@/state/materials";

import { useMaterials } from "./state";

const close = () => useMaterials.setState({ doomed: undefined });

/** Asks before a material goes that parts have. */
export function DeleteMaterial() {
  const material = useMaterials((state) => state.doomed);
  const file = useServer((state) => state.file);
  const document = useCurrentDocument();
  const own = ownMaterial(file, material);
  if (!file || !own) return null;
  const users = partsWith(file, own.id);
  return (
    <AskDialog open title={`Delete ${own.name}?`} onOpenChange={(isOpen) => !isOpen && close()}>
      <p>{users.length === 1 ? "This part gets" : "These parts get"} Plain instead:</p>
      <ul className="scrollbar-room max-h-40 overflow-y-auto">
        {users.map(({ part, document: home }) => (
          <li key={part.id} className="flex gap-2 py-0.5">
            <Icon name="part" />
            <span className="min-w-0 wrap-anywhere">
              {part.name}
              {home.id !== document?.id && (
                <span className="text-small text-muted"> in {home.name}</span>
              )}
            </span>
          </li>
        ))}
      </ul>
      <div className="mt-3 flex gap-1">
        <Button
          variant="main"
          onClick={() => {
            close();
            removeMaterial(own.id);
          }}
        >
          Delete
        </Button>
        <Button onClick={close}>Keep it</Button>
      </div>
    </AskDialog>
  );
}
