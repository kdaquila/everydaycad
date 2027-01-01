import { cn } from "cn";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { EcadDocument, EcadFile, Material } from "@/format";
import { useSelection } from "@/model/selection";
import { Icon } from "@/pieces/Icon";
import { isPanelOpen } from "@/saving/panels";
import { useServer } from "@/server/store";
import { usedUp } from "@/state/combining";
import { customMaterial, setMaterial, useCurrentDocument } from "@/state/file";
import { isBuiltIn, lookOf, materialName, materialsOn } from "@/state/materials";
import { isShown, say, useWindow } from "@/state/window";
import { useBalls } from "@/view/swatches";

import { chosenParts, count } from "./chosen";
import { isFoundWithFamily } from "./finding";
import { askToDelete } from "./MaterialField";
import { MaterialMenu } from "./MaterialMenu";
import { LINES, MaterialRow, PRESSED, type RowActions, WIDE } from "./MaterialRow";
import { type Column, inOrder, sortAgain, sorted, usesIn } from "./sorting";
import { startNaming, useMaterials } from "./state";

/** In pixels. Below this, the classes with `@max-3xl` count. */
const WIDE_ENOUGH = 768;

/** The parts in this document that have a material, and that can be selected. */
function partsHere(file: EcadFile, document: EcadDocument) {
  const on = materialsOn(file);
  const gone = usedUp(document);
  const here = new Map<Material, string[]>();
  for (const { id } of document.parts) {
    const material = on.get(id);
    if (material !== undefined && !gone.has(id))
      here.set(material, [...(here.get(material) ?? []), id]);
  }
  return here;
}

function Head({
  column,
  className,
  children,
  onSort,
}: {
  column: Column;
  className?: string;
  children: ReactNode;
  onSort: (column: Column) => void;
}) {
  const sort = useMaterials((state) => state.sort);
  const isOn = sort.by === column;
  // The most used are on top at first, and names go from A to Z.
  const isDown = (column === "used") !== sort.isTurned;
  return (
    <th
      scope="col"
      aria-sort={isOn ? (isDown ? "descending" : "ascending") : undefined}
      className={cn("px-0 font-medium", className)}
    >
      <button
        type="button"
        className="flex h-7 max-w-full items-center rounded-control px-1.5 hover:bg-raised hover:text-text"
        onClick={() => onSort(column)}
      >
        <span className="truncate">{children}</span>
        {isOn && <Icon name={isDown ? "down" : "up"} />}
      </button>
    </th>
  );
}

function focusRow(table: HTMLElement | null, material: Material | undefined) {
  if (material === undefined) return;
  const row = table?.querySelector<HTMLElement>(`[data-material="${CSS.escape(material)}"]`);
  row?.focus();
  row?.scrollIntoView({ block: "nearest" });
}

function Table({ file, document }: { file: EcadFile; document: EcadDocument }) {
  const sort = useMaterials((state) => state.sort);
  const typed = useMaterials((state) => state.typed);
  // Only a click on a head changes this, so that no row moves away from under the mouse.
  const [order, setOrder] = useState(() => sorted(file, sort));
  const [aimed, setAimed] = useState<Material>();
  const [focused, setFocused] = useState<Material>();
  const [clicked, setClicked] = useState<Material>();
  const [last, setLast] = useState<Material>();
  const [menu, setMenu] = useState<{
    material: Material;
    row: HTMLElement | null;
    isNarrow: boolean;
    x: number;
    y: number;
  }>();
  const scroller = useRef<HTMLDivElement>(null);
  const selected = useSelection((state) => state.selected);
  const parts = useMemo(() => chosenParts(document, selected), [document, selected]);
  const uses = useMemo(() => usesIn(file), [file]);
  const here = useMemo(() => partsHere(file, document), [file, document]);
  const all = useMemo(() => inOrder(file, order), [file, order]);
  const rows = typed.trim() ? all.filter((it) => isFoundWithFamily(file, it, typed)) : all;
  const pictureOf = useBalls(all.map((material) => lookOf(file, material)));
  const at = last !== undefined && rows.includes(last) ? last : rows[0];

  // The browser forgets how far it was scrolled when the panel goes to another place.
  const top = useRef(0);
  useEffect(() => {
    const box = scroller.current;
    const panel = box?.closest("[data-panel-box]");
    const putBack = () => {
      if (box) box.scrollTop = top.current;
    };
    panel?.addEventListener("moved", putBack);
    return () => panel?.removeEventListener("moved", putBack);
  }, []);

  const onSort = (column: Column) => {
    const next = sortAgain(sort, column);
    useMaterials.setState({ sort: next });
    setOrder(sorted(file, next));
    if (scroller.current) scroller.current.scrollTop = 0;
  };

  const ids = parts.map(({ id }) => id);
  /** Whether each of them says so itself. A copy that follows its original can still get it as its own. */
  const haveIt = (material: Material) => parts.every((part) => part.material === material);
  const apply = (material: Material) => {
    if (!ids.length) say("Select parts first. Then Enter gives them this material.");
    else if (!haveIt(material)) setMaterial(ids, material);
  };
  const go = (from: Material, key: string) => {
    const index = rows.indexOf(from);
    const to = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: rows.length - 1 }[key];
    if (to !== undefined) focusRow(scroller.current, rows[to]);
  };
  const remove = (material: Material) => {
    const index = rows.indexOf(material);
    leaving.current = { material, next: rows[index + 1] ?? rows[index - 1] };
    askToDelete(material);
  };

  // Once a row is deleted with the keyboard, the next one has it. Without this, another Del would be for
  // what is selected in the view.
  const leaving = useRef<{ material: Material; next: Material | undefined }>(undefined);
  const isAsking = useMaterials(({ doomed }) => doomed !== undefined);
  useEffect(() => {
    const was = leaving.current;
    if (!was || isAsking) return undefined;
    leaving.current = undefined;
    // The question closes first.
    const soon = setTimeout(() =>
      focusRow(scroller.current, all.includes(was.material) ? was.material : was.next),
    );
    return () => clearTimeout(soon);
  }, [isAsking, all]);

  // These stay the same, and do what the newest ones of the above do.
  const now = { apply, go, remove, here };
  const newest = useRef(now);
  useEffect(() => {
    newest.current = now;
  });
  const [actions] = useState<RowActions>(() => ({
    onAim: (material, isOn) =>
      setAimed((before) => (isOn ? material : before === material ? undefined : before)),
    onFocus: (material, isOn) => {
      setFocused((before) => (isOn ? material : before === material ? undefined : before));
      if (isOn) setLast(material);
    },
    onClick: (material) => {
      setClicked(material);
      setLast(material);
    },
    onKey: (material, event) => {
      const { key, target, currentTarget } = event;
      if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
      if (target instanceof HTMLInputElement) return;
      const isArrow = ["ArrowUp", "ArrowDown", "Home", "End"].includes(key);
      if (isArrow) newest.current.go(material, key);
      else if (target !== currentTarget) return;
      else if (key === "Enter") newest.current.apply(material);
      else if (key === "F2" && !isBuiltIn(material)) startNaming(material);
      // These are about the row, and never about what is selected in the view.
      else if (key === "F2" || ((key === "Delete" || key === "Backspace") && isBuiltIn(material)))
        say(`${materialName(null, material)} is built in, so it can’t be changed or deleted.`);
      else if (key === "Delete" || key === "Backspace") newest.current.remove(material);
      else return;
      event.preventDefault();
    },
    onMenu: (material, event) => {
      event.preventDefault();
      // The menu key and the button have no place of their own.
      const box = event.currentTarget.getBoundingClientRect();
      const isAtMouse = event.type === "contextmenu" && event.clientX + event.clientY > 0;
      const row = event.currentTarget.closest("tr");
      setClicked(material);
      setLast(material);
      setMenu({
        material,
        row,
        isNarrow: (scroller.current?.clientWidth ?? WIDE_ENOUGH) < WIDE_ENOUGH,
        x: isAtMouse ? event.clientX : box.left,
        y: isAtMouse ? event.clientY : box.bottom,
      });
    },
    onApply: (material) => newest.current.apply(material),
    onSelectParts: (material) => {
      // A tool may take what is selected, or not expect that it changes.
      if (isPanelOpen()) say("Close the open tool first.");
      else
        useSelection.setState({
          selected: (newest.current.here.get(material) ?? []).map((part) => ({
            kind: "part",
            part,
            name: "",
          })),
        });
    },
  }));

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-x-1.5 gap-y-1 px-2.5 py-1.5">
        <div className="relative w-56 max-w-full min-w-24 flex-1 @md:flex-none">
          <Input
            placeholder="Search materials"
            aria-label="Search the table"
            value={typed}
            onChange={({ target }) => {
              useMaterials.setState({ typed: target.value });
              if (scroller.current) scroller.current.scrollTop = 0;
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape" && typed) {
                event.stopPropagation();
                event.preventDefault();
                useMaterials.setState({ typed: "" });
              } else if (event.key === "ArrowDown" && at !== undefined) {
                event.preventDefault();
                scroller.current
                  ?.querySelector<HTMLElement>(`[data-material="${CSS.escape(rows[0]!)}"]`)
                  ?.focus();
              }
            }}
          />
        </div>
        <Button className="border border-border" onClick={() => startNaming(customMaterial([]))}>
          <Icon name="plus" />
          New material
        </Button>
        {/* Always one line, so that the table stays where it is. */}
        <p className="min-w-0 truncate px-1.5 text-small text-muted @max-2xl:basis-full">
          {parts.length
            ? `${count(parts.length)} selected`
            : "Select parts first, to give them a material."}
        </p>
      </div>
      <div
        ref={scroller}
        onScroll={({ currentTarget }) => {
          top.current = currentTarget.scrollTop;
        }}
        // As much as the heads are high, so that no row is scrolled to under them.
        className="min-h-0 flex-1 scroll-pt-7.5 overflow-x-hidden overflow-y-auto px-2.5 pb-2"
      >
        <table
          // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-to-interactive-role -- A table that the arrow keys go through is a grid.
          role="grid"
          aria-label="Materials"
          className="w-full table-fixed border-collapse text-left @max-sm:block"
        >
          <thead className="sticky top-0 z-10 bg-surface text-small text-muted @max-sm:block">
            <tr className={LINES}>
              <Head column="material" onSort={onSort}>
                Material
              </Head>
              <Head column="family" className={cn("w-[16%]", WIDE)} onSort={onSort}>
                Family
              </Head>
              <Head column="base" className={cn("w-[18%]", PRESSED)} onSort={onSort}>
                Base
              </Head>
              <th scope="col" className={cn("w-15 px-1.5 font-medium", PRESSED)}>
                <span>Simple</span>
              </th>
              <th scope="col" className={cn("w-18 px-1.5 font-medium", PRESSED)}>
                <span>Realistic</span>
              </th>
              <Head
                column="used"
                className="w-22 @max-sm:col-span-2 @max-sm:w-auto"
                onSort={onSort}
              >
                Used by
              </Head>
              <th aria-label="Apply" className="w-36 @max-sm:hidden" />
              <th aria-label="Menu" className="w-8 @max-sm:hidden" />
            </tr>
          </thead>
          <tbody className="@max-sm:block">
            {rows.map((material) => {
              const isLit = [aimed, focused, clicked].includes(material);
              return (
                <MaterialRow
                  key={material}
                  {...actions}
                  {...{ file, material, isLit }}
                  picture={pictureOf(lookOf(file, material))}
                  used={uses.get(material) ?? 0}
                  here={here.get(material)?.length ?? 0}
                  applyTo={isLit ? ids.length : 0}
                  isOnAll={isLit && haveIt(material)}
                  isClicked={clicked === material}
                  isAt={at === material}
                />
              );
            })}
          </tbody>
        </table>
        {!rows.length && <p className="px-1.5 py-2 text-muted">No material fits that.</p>}
      </div>
      {menu && all.includes(menu.material) && (
        <MaterialMenu
          key={`${menu.material} ${menu.x} ${menu.y}`}
          {...{ file, parts }}
          {...menu}
          onDelete={() => remove(menu.material)}
          onClose={() => setMenu(undefined)}
        />
      )}
    </div>
  );
}

/** Every material in one table: to change your own, and to put one on the selected parts. */
export function MaterialsPanel() {
  const document = useCurrentDocument();
  const file = useServer((state) => state.file);
  const name = useServer((state) => state.name);
  // The pictures take a moment to draw, so only when someone looks. It is also sorted anew then.
  const isSeen = useWindow((state) => isShown("materials", state));
  if (!isSeen || !file || !document) return null;
  return <Table key={name} {...{ file, document }} />;
}
