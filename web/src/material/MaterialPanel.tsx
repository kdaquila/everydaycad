import { cn } from "cn";
import { useEffect, useMemo, useRef } from "react";

import { commandOf, runCommand } from "@/commands/commands";
import { Button } from "@/components/ui/button";
import type { EcadDocument, Material, Part } from "@/format";
import { type Picked, useSelection } from "@/model/selection";
import { EmptyState } from "@/pieces/EmptyState";
import { LabelledRow } from "@/pieces/fields";
import { Icon } from "@/pieces/Icon";
import { setColor, setMaterial, useCurrentDocument } from "@/state/file";
import { isShown, useWindow } from "@/state/window";
import { lookOf, MATERIALS } from "@/view/looks";
import { ballsOf } from "@/view/swatches";
import { useView } from "@/view/view";

import { stopTrying, tryColor, useTrying } from "./trying";

/** The parts that have something selected on them. With only one part, there is nothing to pick. */
function chosenParts(document: EcadDocument | undefined, selected: Picked[]): Part[] {
  const parts = document?.parts ?? [];
  const ids = new Set(selected.map(({ part }) => part));
  const chosen = parts.filter(({ id }) => ids.has(id));
  return !chosen.length && parts.length === 1 ? parts : chosen;
}

/** What all of them have in common, or null if they differ. */
function shared<Value>(values: Value[]) {
  return values.every((value) => value === values[0]) ? values[0] : null;
}

const capital = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

function Swatches({ parts, place }: { parts: Part[]; place: number }) {
  const chosen = shared(parts.map(({ material }) => material));
  const choices: (Material | undefined)[] = [...MATERIALS, undefined];
  const looks = useMemo(
    () => [...MATERIALS, undefined].map((material) => lookOf({ material }, place)),
    [place],
  );
  const balls = useMemo(() => ballsOf(looks), [looks]);
  return (
    <fieldset
      aria-label="Materials"
      className="grid grid-cols-3 gap-1 @md:grid-cols-[repeat(auto-fill,minmax(5rem,1fr))]"
    >
      {choices.map((material, index) => {
        const ball = balls[index];
        return (
          <button
            key={material ?? "none"}
            type="button"
            aria-pressed={chosen === material}
            className="flex flex-col items-center gap-0.5 rounded-control px-0.5 py-1.5 text-small text-muted hover:bg-raised hover:text-text aria-pressed:bg-raised aria-pressed:text-text aria-pressed:outline-2 aria-pressed:-outline-offset-2 aria-pressed:outline-accent"
            onClick={() =>
              setMaterial(
                parts.map(({ id }) => id),
                material,
              )
            }
          >
            {ball ? (
              <img src={ball} alt="" className="size-12" />
            ) : (
              <span
                className="m-1 size-10 rounded-full"
                style={{ background: looks[index]!.color }}
              />
            )}
            {material ? capital(material) : "None"}
          </button>
        );
      })}
    </fieldset>
  );
}

/** Saves the color that was being picked, if there is one. */
function keepTried() {
  const { parts, color } = useTrying.getState();
  stopTrying();
  if (color) setColor(parts, color);
}

function ColorField({ parts, place }: { parts: Part[]; place: number }) {
  const input = useRef<HTMLInputElement>(null);
  const ids = parts.map(({ id }) => id).join(" ");
  const saved = shared(parts.map(({ color }) => color));
  const tried = useTrying((state) => state.color);
  const shown = lookOf({ ...parts[0], color: saved ?? parts[0]?.color }, place).color;
  // React calls every move of the mouse in the color window a change. This is when it closes.
  useEffect(() => {
    const field = input.current;
    const keep = () => {
      keepTried();
      field?.blur();
    };
    field?.addEventListener("change", keep);
    return () => {
      field?.removeEventListener("change", keep);
      stopTrying();
    };
  }, []);
  const hasOwn = parts.some(({ color }) => color);
  return (
    <>
      <LabelledRow label="Color">
        <input
          ref={input}
          type="color"
          className="h-control w-full cursor-pointer rounded-control border border-border bg-input p-1"
          value={tried ?? shown}
          onChange={({ target }) => {
            // Esc in the color window puts back what was there.
            if (target.value === shown) stopTrying();
            else tryColor(ids.split(" "), target.value);
          }}
          onBlur={keepTried} // A click beside the window comes here first.
        />
      </LabelledRow>
      {hasOwn && (
        <Button
          variant="link"
          className="justify-start px-0"
          onClick={() => setColor(ids.split(" "), undefined)}
        >
          Go back to the usual color
        </Button>
      )}
    </>
  );
}

function Choices({ parts, document }: { parts: Part[]; document: EcadDocument }) {
  const isPreview = useView((view) => view.shading === "materials");
  const place = document.parts.findIndex(({ id }) => id === parts[0]?.id);
  const preview = commandOf("materials");
  return (
    <div className="flex flex-col gap-2 px-2.5 py-2">
      <p className="truncate font-semibold">
        {parts.length === 1 ? parts[0]?.name : `${parts.length} parts`}
      </p>
      <Swatches parts={parts} place={place} />
      <ColorField parts={parts} place={place} />
      <Button
        variant="link"
        className={cn("justify-start px-0", isPreview && "hidden")}
        onClick={() => runCommand(preview)}
      >
        <Icon name={preview.icon} />
        Show it in Material preview
      </Button>
    </div>
  );
}

/** What the selected parts are made of, and their color. */
export function MaterialPanel() {
  const document = useCurrentDocument();
  const selected = useSelection((state) => state.selected);
  const isSeen = useWindow((state) => isShown("material", state));
  const parts = chosenParts(document, selected);
  // The swatches take a moment to draw, so only when someone looks.
  if (isSeen && document && parts.length) return <Choices parts={parts} document={document} />;
  if (!document)
    return (
      <EmptyState title="No file open">Open one to see what its parts are made of.</EmptyState>
    );
  return (
    <EmptyState title="No part selected">
      Click a part to say what it is made of. Hold Shift to pick more than one.
    </EmptyState>
  );
}
