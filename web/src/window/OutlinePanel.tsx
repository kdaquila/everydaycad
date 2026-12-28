import { EmptyState } from "@/pieces/EmptyState";
import { useServer } from "@/server/store";

import { DocumentPicker } from "./DocumentPicker";
import { PartsList } from "./PartsList";

/** The open document, with its parts and their steps. */
export function OutlinePanel() {
  const isOpen = useServer(({ file }) => file !== null);
  if (!isOpen)
    return <EmptyState title="No file open">Open one to see its parts and steps.</EmptyState>;
  return (
    <>
      <DocumentPicker />
      <PartsList />
    </>
  );
}
