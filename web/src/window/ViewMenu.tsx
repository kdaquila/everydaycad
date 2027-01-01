import { useRef, useState } from "react";
import { flushSync } from "react-dom";

import { commandOf } from "@/commands/commands";
import { SelectField } from "@/pieces/fields";
import { PlainNumber } from "@/pieces/PlainNumber";
import { useLengths } from "@/units/now";
import { changeSettings, useSettings } from "@/units/settings";
import { useView } from "@/view/view";

import { useCommandState } from "./useCommandState";
import { Option, Section, Setting, ViewBarMenu } from "./viewBarParts";

const [AUTO, OTHER] = ["auto", "other"];

/** How big the squares of the grid are. It is kept for files in this unit. */
function GridSize() {
  const lengths = useLengths();
  const { unit } = lengths;
  const usual = useView((view) => lengths.grid(view.pose.distance).step);
  const grids = useSettings((state) => state.grids);
  const chosen = grids[unit];
  /** Whether Other was picked, which also stays for a size that is in the list. */
  const [isOther, setIsOther] = useState(false);
  const other = useRef<HTMLFormElement>(null);
  const { whyNot: isLocked, isOn } = useCommandState(commandOf("showGrid"));
  const whyNot = isLocked ?? (isOn ? undefined : "Turn on Grid first.");

  const common = lengths.gridChoices.find((size) => Math.abs(size - (chosen ?? 0)) < 1e-6);
  const showsOther = chosen !== undefined && (isOther || common === undefined);
  function startTyping() {
    const field = other.current?.querySelector("input");
    field?.focus();
    field?.select();
  }
  const choose = (size?: number) => changeSettings({ grids: { ...grids, [unit]: size } });
  return (
    <Setting name="Grid size" whyNot={whyNot}>
      <div className="flex flex-col gap-1.5 px-2 pb-1 aria-disabled:[&_span]:text-unavailable">
        <SelectField
          label="Grid size"
          value={showsOther ? OTHER : String(common ?? AUTO)}
          options={[
            [AUTO, `Auto (${lengths.full(usual)})`],
            ...lengths.gridChoices.map((size) => [String(size), lengths.full(size)] as const),
            [OTHER, "Other"],
          ]}
          isDisabled={Boolean(whyNot)}
          onChange={(value) => {
            // Another size starts with the one that shows, to type over.
            flushSync(() => {
              setIsOther(value === OTHER);
              if (value === OTHER) choose(chosen ?? usual);
              else choose(value === AUTO ? undefined : Number(value));
            });
            if (value === OTHER) startTyping();
          }}
        />
        {showsOther && (
          <form
            ref={other}
            onSubmit={(event) => {
              event.preventDefault();
              // The number counts once the field is left. The keyboard stays there for the next one.
              const field = event.currentTarget.querySelector("input");
              flushSync(() => field?.blur());
              startTyping();
            }}
          >
            <PlainNumber
              label="Other size"
              unit="mm"
              value={chosen}
              problemWith={lengths.whyNotGrid}
              onDone={(size) => {
                // The field stays, also for a size that is in the list.
                setIsOther(true);
                choose(size);
              }}
              isDisabled={Boolean(whyNot)}
            />
          </form>
        )}
      </div>
    </Setting>
  );
}

/** Where you look from, and what there is to see. How the parts are drawn is in Display. */
export const ViewMenu = () => (
  <ViewBarMenu name="View" className="w-64">
    {(close) => (
      <>
        <Option id="snapping" />
        <Section title="Camera">
          <Option id="home" />
          <Option id="zoomToFit" />
          <Option id="orthographic" />
        </Section>
        <Section title="Section">
          <Option id="section" onPanel={close} />
          <Option id="editSection" onPanel={close} />
          <Option id="flipSection" />
        </Section>
        <Section title="Show">
          <Option id="showGrid" />
          <GridSize />
          <Option id="showAxes" />
          <Option id="showBodies" />
          <Option id="showSketches" />
          <Option id="showReference" />
        </Section>
      </>
    )}
  </ViewBarMenu>
);
