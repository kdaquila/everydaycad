import { DocumentPicker } from "./DocumentPicker";
import { PartsList } from "./PartsList";

/** The open document, with its parts and their steps. */
export function ModelPanel() {
  return (
    <>
      <DocumentPicker />
      <PartsList />
    </>
  );
}
