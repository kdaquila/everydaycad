import { holdFile, showFile } from "@/leaving/moves";
import { DRAFT, isDraft } from "@/server/drafts";
import { useServer } from "@/server/store";

/*
 * The page's address says which folder and file are open, as in `/?folder=1a2b#file=bracket.ecad.json`.
 * The folder is an id that the server knows. The page keeps its folder for as long as it lives:
 * going to another one loads the page again, so nothing of the old folder is left in it. Only a draft,
 * or a copy, goes along into the folder that it is saved in.
 *
 * A draft is in it as well, as in `/#draft=3c4d`. Without a file, the page opens the draft there is.
 */

export const addressOf = (folder: string | null, file: string | null) =>
  `/${folder ? `?${new URLSearchParams({ folder })}` : ""}${file ? `#${inHash(file)}` : ""}`;

const inHash = (file: string) =>
  isDraft(file)
    ? new URLSearchParams({ draft: file.slice(DRAFT.length) })
    : new URLSearchParams({ file });

function fileInAddress() {
  const hash = new URLSearchParams(window.location.hash.slice(1));
  const draft = hash.get("draft");
  return draft ? `${DRAFT}${draft}` : hash.get("file");
}

function showInAddress() {
  const { folder, name, opening } = useServer.getState();
  // While the first file is on its way, it is there already.
  const file = name ?? opening;
  window.history.replaceState(null, "", addressOf(folder, file === DRAFT ? null : file));
}

function openFromAddress() {
  const { name: open } = useServer.getState();
  const name = fileInAddress();
  if (name) showFile(name, showInAddress);
  else if (isDraft(open)) showInAddress();
  // Without any file open, it goes to the draft by itself.
  else if (open) showFile(DRAFT, showInAddress);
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
