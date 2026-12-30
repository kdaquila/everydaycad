import { create } from "zustand";

import type { EcadFile } from "@/format";
import { closeRender } from "@/render/mode";
import { useServer } from "@/server/store";
import { type NewId, newIdOf, oldDocumentId } from "@/state/edits";
import { cameraIn, currentDocument, useCurrentDocument, useFile } from "@/state/file";
import { heading, isOrthographic, switchProjection, useView } from "@/view/view";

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

/** The same camera in the file as it is now, if it is still there. What just got a new id goes by that,
 * as its old one is someone else's camera now. */
function followed(id: string | undefined, ids: NewId[]) {
  const document = currentDocument();
  if (id === undefined || !document) return undefined;
  const now = newIdOf(ids, "documents", oldDocumentId(ids, document.id), "cameras", id);
  return cameraIn(document, now)?.id;
}

function follow(ids: NewId[] = []) {
  const { active, renaming } = useCameras.getState();
  const next = { active: followed(active, ids), renaming: followed(renaming, ids) };
  if (next.active !== active || next.renaming !== renaming) useCameras.setState(next);
}
/** Another lens for the camera that the view is at, also by an undo, is one for the view too. */
function followLens(before: EcadFile | null) {
  const { active } = useCameras.getState();
  const old = before?.documents
    .flatMap(({ cameras = [] }) => cameras)
    .find(({ id }) => id === active);
  const lens = activeCamera()?.lens;
  if (!old || !activeCamera()) return;
  const wasFlat = old.lens === "orthographic";
  if (wasFlat === (lens === "orthographic")) return;
  // It could have had another one already, such as before an update from the view.
  if (isOrthographic({ ...useView.getState(), ...heading() }) !== wasFlat) return;
  closeRender();
  switchProjection();
}

useServer.subscribe((now, before) => {
  if (now.file === before.file) return; // Such as a file that got another name.
  if (now.name === before.name) {
    follow(now.newIds === before.newIds ? [] : (now.newIds ?? []));
    followLens(before.file);
  } else useCameras.setState({ active: undefined, renaming: undefined });
});
useFile.subscribe((now, before) => now.currentId !== before.currentId && follow());
