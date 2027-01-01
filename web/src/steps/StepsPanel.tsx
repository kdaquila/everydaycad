import { cn } from "cn";
import { Fragment, type RefObject, useEffect, useMemo, useRef } from "react";

import type { EcadDocument, EcadFile, Step } from "@/format";
import { useSeenDocument } from "@/hiding/leftOut";
import { useLeftOut } from "@/hiding/marker";
import { isShaping } from "@/hiding/steps";
import { flaggedRows } from "@/list/actions";
import { Flagged } from "@/list/rowParts";
import { showRelated, whenItChanges } from "@/list/inSight";
import { RowMenu } from "@/list/RowMenu";
import { stepKey } from "@/list/rows";
import { useList } from "@/list/state";
import { useLook } from "@/list/useLook";
import { useProblems } from "@/model/open";
import { EmptyState } from "@/pieces/EmptyState";
import type { Problem } from "@/server/messages";
import { useServer } from "@/server/store";
import { useCurrentDocument } from "@/state/file";
import { placeOf, useWindow } from "@/state/window";

import { FilterMenu } from "./FilterMenu";
import { filtered, filterIn, type Group, rowsIn } from "./rows";
import { placeIn, StepMarker, useDrag } from "./StepMarker";
import { GroupItem, StepItem } from "./StepItem";

const NONE: Problem[] = [];
const LINE = 16; // pixels, for a mouse that turns by lines

/** The wheel goes through the steps, also where they go from left to right. */
function useWheel(scroller: RefObject<HTMLDivElement | null>, isSideways: boolean) {
  useEffect(() => {
    const box = scroller.current;
    if (!box || !isSideways) return undefined;
    const turn = (event: WheelEvent) => {
      if (event.deltaX || event.ctrlKey || box.scrollWidth <= box.clientWidth) return;
      // A long message scrolls by itself.
      for (
        let at = event.target instanceof Element ? event.target : null;
        at && at !== box;
        at = at.parentElement
      )
        if (at.scrollHeight > at.clientHeight && getComputedStyle(at).overflowY === "auto") return;
      event.preventDefault();
      box.scrollLeft += event.deltaY * (event.deltaMode ? LINE : 1);
    };
    // React's own one can't keep the page from scrolling.
    box.addEventListener("wheel", turn, { passive: false });
    return () => box.removeEventListener("wheel", turn);
  }, [scroller, isSideways]);
}

const goToEnd = (box: HTMLElement) => {
  box.scrollLeft = box.scrollWidth;
  box.scrollTop = box.scrollHeight;
};
const isAtItsEnd = (box: HTMLElement) =>
  box.scrollWidth - box.clientWidth - box.scrollLeft < 2 &&
  box.scrollHeight - box.clientHeight - box.scrollTop < 2;

function Steps({
  file,
  document,
  problems,
}: {
  file: EcadFile;
  document: EcadDocument;
  problems: Problem[];
}) {
  const isSideways = useWindow((state) => placeOf("steps", state) === "bottom");
  const asked = useList((state) => state.filter);
  const filter = filterIn(document, asked);
  const items = useMemo(() => filtered(file, document, filter), [file, document, filter]);
  const rows = useMemo(() => rowsIn(items), [items]);
  const names = useMemo(
    () => new Map(document.parts.map(({ id, name }) => [id, name])),
    [document],
  );
  const look = useLook("steps", document, rows, problems);
  const { folded, doomed, wrong, chosen, chosenParts, related, isSeen, at } = look;
  const { stateOf, lookOf } = look;

  // It starts at the end, and goes there for each new step, as that is where the work is.
  const scroller = useRef<HTMLDivElement>(null);
  useWheel(scroller, isSideways);
  const seen = useRef<{ showing: string; last?: string }>({ showing: "" });
  const isAtEnd = useRef(true);
  const { length } = document.steps;
  const last = document.steps.at(-1)?.id;
  useEffect(() => {
    const box = scroller.current;
    if (!isSeen || !box) return;
    const showing = `${document.id} ${filter} ${isSideways}`;
    const before = seen.current;
    seen.current = { showing, last };
    const isOther = before.showing !== showing;
    const isNew = !isOther && last !== before.last;
    // It also stays there when a message makes the list longer. What is selected has to stay in sight.
    if (isNew || (at === undefined && (isOther || isAtEnd.current))) {
      goToEnd(box);
      isAtEnd.current = true;
    }
  });
  // A part has no step of its own here, so this goes to those that shape it.
  const partsNow = at === undefined && isSeen ? [...chosenParts].join(" ") : "";
  useEffect(() => {
    const box = scroller.current;
    if (!partsNow || !box) return;
    showRelated("steps", box);
    isAtEnd.current = isAtItsEnd(box);
  }, [partsNow]);
  const isFree = at === undefined;
  useEffect(() => {
    const box = scroller.current;
    if (!box || !isFree) return undefined;
    // The panel gets its final size only after it is drawn, and another one with the window.
    return whenItChanges(box, () => {
      if (isAtEnd.current) goToEnd(box);
    });
  }, [isFree]);

  const isRelated = ({ id, part }: Step) =>
    related.has(id) || (part !== undefined && chosenParts.has(part));
  const seenNow = useSeenDocument();
  const leftOut = useLeftOut();
  /** What is hidden is only grey in the Outline. Here, steps are for the marker or for a tool. */
  const lookOfStep = (step: Step) => {
    const { whyNot } = lookOf(step);
    return { whyNot, isFaint: whyNot !== undefined || leftOut.has(step.id) };
  };
  const count = length - leftOut.size;
  const markerPlace = placeIn(document, items, folded, count);
  const drag = useDrag({ document, items, folded, scroller, isSideways, count, isAtEnd });
  const marker = <StepMarker key="the marker" {...{ document, isSideways, count }} {...drag} />;
  const stepItem = (step: Step, depth: number) => {
    const key = stepKey(step.id);
    return (
      <StepItem
        key={step.id}
        {...{ step, isSideways, depth }}
        part={isShaping(step) ? names.get(step.part ?? "") : undefined}
        problems={wrong.get(key) ?? NONE}
        isSelected={chosen.has(step.id)}
        isRelated={isRelated(step)}
        isDoomed={doomed.has(step.id)}
        {...lookOfStep(step)}
        {...stateOf(key)}
      />
    );
  };
  const groupItems = (group: Group) => {
    const { key, name, steps } = group;
    const isFolded = folded.has(key);
    return (
      <fieldset
        key={key}
        aria-label={name}
        className={cn("min-w-0", isSideways && "flex shrink-0 gap-1 rounded-control bg-well")}
      >
        <GroupItem
          {...{ group, isSideways, isFolded }}
          depth={0}
          flags={isFolded ? steps.filter(({ id }) => wrong.has(stepKey(id))).length : 0}
          isSelected={steps.every(({ id }) => chosen.has(id))}
          // What stands out inside it can't be seen then.
          isRelated={isFolded && steps.some((step) => isRelated(step) || chosen.has(step.id))}
          isDoomed={steps.every(({ id }) => doomed.has(id))}
          isFaint={steps.every((step) => lookOfStep(step).isFaint)}
          shown={isFolded && markerPlace.within === key ? markerPlace.shown : undefined}
          {...stateOf(key)}
        />
        {!isFolded &&
          steps.map((step) => (
            <Fragment key={step.id}>
              {markerPlace.inside === step.id && marker}
              {stepItem(step, 1)}
            </Fragment>
          ))}
      </fieldset>
    );
  };
  const flagged = (
    <Flagged rows={flaggedRows(document, seenNow ?? document, problems)} isInLine={isSideways} />
  );
  return (
    <div data-list="steps" className="flex h-full flex-col">
      <div className="flex shrink-0 items-center gap-1 px-2 pt-1">
        <FilterMenu document={document} />
        {isSideways && flagged}
      </div>
      <div
        ref={scroller}
        onScroll={({ currentTarget: box }) => {
          isAtEnd.current = isAtItsEnd(box);
        }}
        className={cn(
          "min-h-0 flex-1 overflow-auto px-2 pt-1",
          !isSideways && "pb-2",
          isSideways && items.length > 0 && "flex items-stretch gap-1 pb-1",
        )}
      >
        {items.flatMap((item, index) => [
          markerPlace.index === index && marker,
          item.kind === "group" ? groupItems(item) : stepItem(item, 0),
        ])}
        {items.length > 0 && markerPlace.index === items.length && marker}
        {!items.length &&
          (length ? (
            <EmptyState title="No such steps yet">Choose All steps to see the others.</EmptyState>
          ) : (
            <EmptyState title="No steps yet">
              Every sketch, extrude and other step will be listed here, in the order they are made.
            </EmptyState>
          ))}
        {!isSideways && flagged}
      </div>
      <RowMenu list="steps" />
    </div>
  );
}

/** Every step of the open document in its order, as the way that it was made. */
export function StepsPanel() {
  const file = useServer((state) => state.file);
  const document = useCurrentDocument();
  const problems = useProblems();
  if (!file || !document) return null;
  return <Steps {...{ file, document, problems }} />;
}
