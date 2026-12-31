import { useServer } from "@/server/store";
import { isSavedBuilt } from "@/saving/savedSolids";
import { currentDocument } from "@/state/file";

/**
 * Why it isn't known where the parts are. Joints can have put them somewhere else than the file says,
 * and only the engine knows where. What stays, or is held together, has to go by that.
 */
export function whyNotPlaced() {
  if (!currentDocument()?.joints.length) return undefined;
  const { connection, engine } = useServer.getState();
  if (connection !== "connected") return "There's no connection to EverydayCAD right now.";
  if (engine === "failed")
    return "The engine isn't running, so it can't say where the joints have the parts.";
  return undefined;
}

/** Whether the engine still has to say it. */
export const isUnbuilt = () => Boolean(currentDocument()?.joints.length) && !isSavedBuilt();
