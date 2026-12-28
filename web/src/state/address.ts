import { holdFile, showFile } from "@/leaving/moves";
import { useServer } from "@/server/store";

import { useWindow } from "./window";

/** The name of the file in the page's address, such as `#file=bracket.ecad.json`. */
const fileInAddress = () => new URLSearchParams(window.location.hash.slice(1)).get("file");

function showInAddress() {
  const { name } = useServer.getState();
  const { pathname, search } = window.location;
  const hash = name ? `#${new URLSearchParams({ file: name })}` : "";
  window.history.replaceState(null, "", `${pathname}${search}${hash}`);
}

function openFromAddress() {
  const name = fileInAddress();
  if (name) showFile(name, showInAddress);
  // Without any file, the view offers them all already.
  else if (useServer.getState().name) useWindow.setState({ fileDialog: "open" });
}

/** Keeps the open file's name in the address, so that reloading the page opens it again. */
export function followAddress() {
  useServer.setState({ isHeld: (name) => holdFile(name, showInAddress) });
  useServer.subscribe(({ name, notice }, before) => {
    // A file that couldn't be opened makes way for the one that is.
    const hasFailed =
      notice !== before.notice && notice?.kind === "failed" && notice.name === fileInAddress();
    if (name !== before.name || hasFailed) showInAddress();
  });
  window.addEventListener("hashchange", openFromAddress);
  openFromAddress();
}
