import { EmptyState } from "@/pieces/EmptyState";

import { DocumentPicker } from "./DocumentPicker";

/** The open document, with its parts and their steps once there are any. */
export function ModelPanel() {
  return (
    <>
      <DocumentPicker />
      <EmptyState title="No parts yet">
        Parts and the steps that make them will be listed here.
      </EmptyState>
    </>
  );
}
