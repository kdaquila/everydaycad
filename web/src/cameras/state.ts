import { create } from "zustand";

import { useServer } from "@/server/store";
import { newIdOf, oldDocumentId } from "@/state/edits";
import { cameraIn, currentDocument, useCurrentDocument, useFile } from "@/state/file";

/* The cameras themselves are in the file. This is only what the page remembers about them. */

interface CamerasState {
  /** The one that someone went to or saved last. The edge of its picture can show, wherever the view is. */
  active?: string;
  showsEdge: boolean;
  /** The one whose name can be typed. */
  renaming?: string;
}

export const useCameras = create<CamerasState>(() => ({ showsEdge: true }));

export const activeCamera = () => cameraIn(currentDocument(), useCameras.getState().active);

export function useActiveCamera() {
  const document = useCurrentDocument();
  return cameraIn(
    document,
    useCameras((state) => state.active),
  );
}

/** The same camera in the file as it is now, if it is still there. */
function followed(id: string | undefined) {
  const document = currentDocument();
  if (id === undefined || !document) return undefined;
  if (cameraIn(document, id)) return id;
  const ids = useServer.getState().newIds ?? [];
  const now = newIdOf(ids, "documents", oldDocumentId(ids, document.id), "cameras", id);
  return cameraIn(document, now) && now;
}

function follow() {
  const { active, renaming } = useCameras.getState();
  const next = { active: followed(active), renaming: followed(renaming) };
  if (next.active !== active || next.renaming !== renaming) useCameras.setState(next);
}
useServer.subscribe((now, before) => {
  if (now.file === before.file) return; // Such as a file that got another name.
  if (now.name === before.name) follow();
  else useCameras.setState({ active: undefined, renaming: undefined });
});
useFile.subscribe((now, before) => now.currentId !== before.currentId && follow());
