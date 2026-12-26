import { useServer } from "@/server/store";

import { openAnother } from "./file";
import { useWindow } from "./window";

/** The name of the file in the page's address, such as `#file=bracket.ecad.json`. */
const fileInAddress = () => new URLSearchParams(window.location.hash.slice(1)).get("file");

function openFromAddress() {
  const name = fileInAddress();
  if (name) openAnother(name);
  else useWindow.setState({ fileDialog: "open" });
}

/** Keeps the open file's name in the address, so that reloading the page opens it again. */
export function followAddress() {
  useServer.subscribe(({ name, notice }, before) => {
    // A file that couldn't be opened makes way for the one that is.
    const hasFailed =
      notice !== before.notice && notice?.kind === "failed" && notice.name === fileInAddress();
    if (name === before.name && !hasFailed) return;
    const { pathname, search } = window.location;
    const hash = name ? `#${new URLSearchParams({ file: name })}` : "";
    window.history.replaceState(null, "", `${pathname}${search}${hash}`);
  });
  window.addEventListener("hashchange", openFromAddress);
  openFromAddress();
}
