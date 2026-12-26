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
  useServer.subscribe(({ name }, before) => {
    if (name && name !== before.name) {
      window.history.replaceState(null, "", `#${new URLSearchParams({ file: name })}`);
    }
  });
  window.addEventListener("hashchange", openFromAddress);
  openFromAddress();
}
