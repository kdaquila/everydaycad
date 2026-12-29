import { create } from "zustand";

import { isDraft } from "@/server/drafts";
import { useServer } from "@/server/store";

import { useWindow } from "./window";

/** What the draft has to be saved for, if there is something. The window for saving it shows this. */
export const useSaving = create<{ why?: string }>(() => ({}));

let settle: ((isSaved: boolean) => void) | undefined;

/** Asks for a name and a folder for the open draft. Gives back whether it is a file after that. */
export function askToSave(why?: string): Promise<boolean> {
  if (!isDraft(useServer.getState().name)) return Promise.resolve(true);
  settle?.(false);
  useSaving.setState({ why }, true);
  useWindow.setState({ fileDialog: "save" });
  return new Promise((resolve) => (settle = resolve));
}

const isSaving = ({ fileDialog } = useWindow.getState()) => fileDialog === "save";

useWindow.subscribe((now, before) => {
  if (isSaving(now) || !isSaving(before)) return;
  settle?.(!isDraft(useServer.getState().name));
  settle = undefined;
});

/** It is a file now, whether from here or from another tab. */
useServer.subscribe(({ name }, before) => {
  if (name !== before.name && !isDraft(name) && isSaving())
    useWindow.setState({ fileDialog: undefined });
});
