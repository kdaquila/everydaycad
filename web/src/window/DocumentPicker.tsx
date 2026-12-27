import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { commandOf, runCommand } from "@/commands/commands";
import { useServer } from "@/server/store";
import type { EcadDocument } from "@/format";
import { copyDocument, dropDocument, showDocument } from "@/leaving/moves";
import { Icon } from "@/pieces/Icon";
import { ListRow } from "@/pieces/ListRow";
import { MenuAction } from "@/pieces/MenuAction";
import { renameDocument, useCurrentDocument, whyNotDeleteDocument } from "@/state/file";
import { startRename, useWindow } from "@/state/window";

const setChoosing = (choosingDocument: boolean) =>
  useWindow.setState({ choosingDocument, renamingId: undefined });

function RenameField({ document }: { document: EcadDocument }) {
  // Another program can rename it meanwhile. Only typing something else overrules that.
  const [start] = useState(document.name);
  const keep = (typed: string) => {
    if (typed !== start) renameDocument(document.id, typed);
    useWindow.setState({ renamingId: undefined });
  };
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  return (
    <Input
      ref={input}
      aria-label={`New name for ${document.name}`}
      defaultValue={start}
      onBlur={(event) => keep(event.target.value)}
      onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== "Escape") return;
        // Esc keeps the new name too, and leaves the list open.
        event.stopPropagation();
        event.preventDefault();
        event.currentTarget.blur();
      }}
    />
  );
}

function RowMenu({ document: { id, name } }: { document: EcadDocument }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button size="icon" aria-label={`Options for ${name}`} />}>
        <Icon name="more" />
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        <MenuAction icon="rename" name="Rename" onClick={() => startRename(id)} />
        <MenuAction icon="copy" name="Duplicate" onClick={() => copyDocument(id)} />
        <MenuAction
          icon="delete"
          name="Delete"
          whyNot={whyNotDeleteDocument()}
          onClick={() => dropDocument(id)}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function choose(document: EcadDocument) {
  setChoosing(false);
  showDocument(document);
}

function DocumentList() {
  const documents = useServer(({ file }) => file?.documents) ?? [];
  const currentId = useCurrentDocument()?.id;
  const renamingId = useWindow((state) => state.renamingId);
  const [typed, setTyped] = useState("");

  const found = documents.filter(({ name }) =>
    name.toLowerCase().includes(typed.trim().toLowerCase()),
  );
  return (
    <>
      <Input
        placeholder="Search documents"
        aria-label="Search documents"
        className="mb-1"
        value={typed}
        onChange={(event) => setTyped(event.target.value)}
        onKeyDown={(event) => event.key === "Enter" && found[0] && choose(found[0])}
      />
      {found.map((document) =>
        document.id === renamingId ? (
          <RenameField key={document.id} document={document} />
        ) : (
          <ListRow
            key={document.id}
            icon="file"
            name={document.name}
            isSelected={document.id === currentId}
            onClick={() => choose(document)}
            actions={<RowMenu document={document} />}
          />
        ),
      )}
      {!found.length && documents.length > 0 && (
        <p className="px-2 py-1.5 text-muted">No document has that name.</p>
      )}
      <Button
        variant="link"
        className="mt-1 w-full justify-start px-2"
        onClick={() => {
          runCommand(commandOf("newDocument"));
          setChoosing(false);
        }}
      >
        <Icon name="plus" />
        New document
      </Button>
    </>
  );
}

/** Shows the open document. Click it for the others. */
export function DocumentPicker() {
  const name = useCurrentDocument()?.name ?? "No documents yet";
  const isOpen = useWindow((state) => state.choosingDocument);
  return (
    <Popover open={isOpen} onOpenChange={setChoosing}>
      <PopoverTrigger
        aria-label={`Current document: ${name}`}
        className="m-2 flex h-tool w-[calc(100%-1rem)] items-center gap-2 rounded-control bg-well px-2.5 font-semibold hover:bg-raised"
      >
        <Icon name="file" />
        <span className="flex-1 truncate text-left">{name}</span>
        <Icon name="down" />
      </PopoverTrigger>
      <PopoverContent className="w-(--anchor-width)">
        <DocumentList />
      </PopoverContent>
    </Popover>
  );
}
