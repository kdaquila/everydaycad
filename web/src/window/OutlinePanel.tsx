import { useServer } from "@/server/store";

import { DocumentPicker } from "./DocumentPicker";
import { PartsList } from "./PartsList";

/** The open document, with its parts and their steps. */
export function OutlinePanel() {
  const isOpen = useServer(({ file }) => file !== null);
  if (!isOpen) return null;
  return (
    <>
      <DocumentPicker />
      <PartsList />
    </>
  );
}
