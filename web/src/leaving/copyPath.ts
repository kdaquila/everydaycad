import { copyText } from "@/model/copyName";
import { isDraft } from "@/server/drafts";
import { useServer } from "@/server/store";
import { isNotSaved } from "@/state/file";

import { joined } from "./folders";

/** Why there is no path to copy right now. */
export function whyNotCopyPath() {
  const { name, folderPath } = useServer.getState();
  if (isDraft(name)) return "Save the draft first.";
  return name && folderPath ? undefined : "Open a file first.";
}

/** Copies where the open file is, to tell an agent in a chat which one to work on. */
export function copyPath() {
  const { name, folderPath } = useServer.getState();
  if (!name || !folderPath) return;
  const path = joined(folderPath, name);
  const more = isNotSaved() ? "The file doesn't have the latest changes yet." : "";
  void copyText(path, path, more);
}
