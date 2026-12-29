import type { EcadFile } from "@/format";
import { useServer } from "@/server/store";

import { newFile } from "./edits";
import { useFile } from "./file";

/** Puts a file in the page as if it was just opened, with no server. */
export function openForTest(file: EcadFile = newFile("Document 1")) {
  useServer.setState({ name: null, file: null });
  useServer.setState({
    connection: "connected",
    engine: "ready",
    files: [],
    folder: "folder",
    folderName: null,
    folderPath: null,
    name: "test.ecad.json",
    file,
    solids: { name: "test.ecad.json", revision: "", parts: [], sketches: [], problems: [] },
    isBuilding: false,
    saved: true,
    stuck: false,
    opening: null,
    notice: null,
    working: {},
    clashes: [],
    revision: "",
  });
  useFile.setState({ currentId: file.documents[0]?.id ?? "", past: [], future: [] });
}
