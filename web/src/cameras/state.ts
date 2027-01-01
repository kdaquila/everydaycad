import { create } from "zustand";

import type { Camera, EcadFile } from "@/format";
import { isSame } from "@/isSame";
import { closeRender } from "@/render/mode";
import { useServer } from "@/server/store";
import { type NewId, newIdOf, oldDocumentId } from "@/state/edits";
import { cameraIn, currentDocument, useCurrentDocument, useFile } from "@/state/file";
import { flyTo, leaveCamera, useView } from "@/view/view";

import { poseOf } from "./pose";

/* The cameras themselves are in the file. This is only what the page remembers about them. */

interface CamerasState {
  /** Whether the edge of the picture shows while you look through a camera. */
  showsEdge: boolean;
  /** The one whose name can be typed. */
  renaming?: string;
}

export const useCameras = create<CamerasState>(() => ({ showsEdge: true }));

/** The camera that the 3D view looks through, or is on its way to. In the free view there is none. */
export const activeCamera = () => cameraIn(currentDocument(), useView.getState().camera);

export function useActiveCamera() {
  const document = useCurrentDocument();
  return cameraIn(
    document,
    useView((view) => view.camera),
  );
}

/** Takes the 3D view to a camera, to look through it. */
export const lookThrough = (camera: Camera) =>
  flyTo(poseOf(camera), undefined, {
    id: camera.id,
    orthographic: camera.lens === "orthographic",
  });

/** The same camera in the file as it is now, if it is still there. What just got a new id goes by that,
 * as its old one is someone else's camera now. */
function followed(id: string | undefined, ids: NewId[]) {
  const document = currentDocument();
  if (id === undefined || !document) return undefined;
  const now = newIdOf(ids, "documents", oldDocumentId(ids, document.id), "cameras", id);
  return cameraIn(document, now)?.id;
}

function follow(ids: NewId[] = []) {
  const { renaming } = useCameras.getState();
  const nowRenaming = followed(renaming, ids);
  if (nowRenaming !== renaming) useCameras.setState({ renaming: nowRenaming });
  const { camera } = useView.getState();
  const nowCamera = followed(camera, ids);
  if (nowCamera === camera) return;
  if (nowCamera === undefined) leaveCamera();
  else useView.setState({ camera: nowCamera });
}

const placeOf = ({ at, look_at, turn, lens }: Camera) => ({ at, look_at, turn, lens });

/** Who looks through a camera goes along when it is moved or gets another lens, also by an undo. */
function goAlong(before: EcadFile | null) {
  const now = activeCamera();
  const old = before?.documents
    .flatMap(({ cameras = [] }) => cameras)
    .find(({ id }) => id === now?.id);
  if (!old || !now || isSame(placeOf(old), placeOf(now))) return;
  closeRender();
  lookThrough(now);
}

useServer.subscribe((now, before) => {
  if (now.file === before.file) return; // Such as a file that got another name.
  if (now.name === before.name) {
    follow(now.newIds === before.newIds ? [] : (now.newIds ?? []));
    goAlong(before.file);
  } else {
    useCameras.setState({ renaming: undefined });
    leaveCamera();
  }
});
useFile.subscribe((now, before) => now.currentId !== before.currentId && follow());
