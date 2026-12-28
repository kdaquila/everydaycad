import { holdFile, showFile } from "@/leaving/moves";
import { useServer } from "@/server/store";

import { useWindow } from "./window";

/*
 * The page's address says which folder and file are open, as in `/?folder=1a2b#file=bracket.ecad.json`.
 * The folder is an id that the server knows. The page keeps its folder for as long as it lives:
 * going to another one loads the page again, so nothing of the old folder is left in it.
 */

export const addressOf = (folder: string | null, file: string | null) =>
  `/${folder ? `?${new URLSearchParams({ folder })}` : ""}${file ? `#${new URLSearchParams({ file })}` : ""}`;

const fileInAddress = () => new URLSearchParams(window.location.hash.slice(1)).get("file");

function showInAddress() {
  const { folder, name, opening } = useServer.getState();
  // While the first file is on its way, it is there already.
  window.history.replaceState(null, "", addressOf(folder, name ?? opening));
}

function openFromAddress() {
  const name = fileInAddress();
  if (name) showFile(name, showInAddress);
  // Without any file, the view offers them all already.
  else if (useServer.getState().name) useWindow.setState({ fileDialog: "open" });
}

/** Keeps the open file and its folder in the address, so that reloading the page opens it again. */
export function followAddress() {
  useServer.setState({ isHeld: (name) => holdFile(name, showInAddress) });
  useServer.subscribe(({ name, folder, notice }, before) => {
    // A file that couldn't be opened makes way for the one that is.
    const hasFailed =
      notice !== before.notice && notice?.kind === "failed" && notice.name === fileInAddress();
    if (name !== before.name || folder !== before.folder || hasFailed) showInAddress();
  });
  window.addEventListener("hashchange", openFromAddress);
  openFromAddress();
}
