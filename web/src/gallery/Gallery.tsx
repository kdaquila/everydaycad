import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { EmptyState } from "@/pieces/EmptyState";
import { NumberField, TextField } from "@/pieces/fields";
import { FlapOut } from "@/pieces/FlapOut";
import { ListRow } from "@/pieces/ListRow";
import { MenuAction } from "@/pieces/MenuAction";
import { TipCard } from "@/pieces/Tip";
import { ToolButton, ToolGroup } from "@/pieces/ToolButton";
import { ToolPanel } from "@/pieces/ToolPanel";

const nothing = () => {};
const colors = [
  ["bar", "tabs", "surface", "well", "input", "raised", "float", "view", "tip", "gap", "border"],
  ["text", "muted", "unavailable", "link", "error-text", "focus"],
  ["accent", "selected", "selected-row", "ok", "warning", "error"],
  ["edge", "edge-alone"],
  ["hovered", "selected-face", "selected-glow", "light", "light-below"],
  ["held", "loose", "moving", "axis-x", "axis-y", "axis-z", "plane"],
];

/** One piece in one state. `show` makes it look hovered or focused. */
function State({ name, show, children }: { name: string; show?: string; children: ReactNode }) {
  return (
    <div data-show={show} className="w-60">
      <p className="mb-1 text-small text-muted">{name}</p>
      {children}
    </div>
  );
}

function Piece({ name, children }: { name: string; children: ReactNode }) {
  return (
    <section className="rounded-float bg-surface p-3">
      <h2 className="mb-2 font-semibold">{name}</h2>
      <div className="flex flex-wrap gap-4">{children}</div>
    </section>
  );
}

function Tool(props: { whyNot?: string; isOn?: boolean }) {
  return (
    <div className="flex items-start gap-2">
      <div className="flex-1">
        <ToolGroup vertical>
          <ToolButton icon="extrude" name="Extrude" shortcut="E" onClick={nothing} {...props} />
        </ToolGroup>
      </div>
      <ToolGroup>
        <ToolButton compact icon="grid" name="Grid" onClick={nothing} {...props} />
      </ToolGroup>
    </div>
  );
}

const flapOut = (inUse?: string, areAllGrey?: boolean) => (
  <ToolGroup vertical>
    <ToolButton icon="extrude" name="Extrude" shortcut="E" onClick={nothing} />
    <FlapOut icon="more" name="More" label="More in Solid" inUse={inUse} areAllGrey={areAllGrey}>
      <MenuAction
        icon="revolve"
        name="Revolve"
        isOn={Boolean(inUse)}
        whyNot={areAllGrey ? "Draw a sketch first." : undefined}
        onClick={nothing}
      />
      <MenuAction icon="hole" name="Quick hole" whyNot="Make a part first." onClick={nothing} />
    </FlapOut>
  </ToolGroup>
);

const tool = <Tool />;
const field = <NumberField label="Distance" value="wall * 2" onChange={nothing} />;
const row = <ListRow icon="sketch" name="Sketch 1" onClick={nothing} />;
const buttons = (
  <>
    <Button onClick={nothing}>Ghost</Button>
    <Button variant="link" onClick={nothing}>
      Link
    </Button>
  </>
);

/** Tool panels float, so here they are put back in line. */
const panel = (ok?: { run: () => void; whyNot?: string }) => (
  <div className="[&>form]:static!">
    <ToolPanel title="Extrude" ok={ok} onClose={nothing}>
      {field}
    </ToolPanel>
  </div>
);

/** Every shared piece in each of its states. Only `npm run dev` serves this page. */
export function Gallery() {
  return (
    <main className="flex h-full flex-col gap-3 overflow-auto p-3">
      <Piece name="ToolButton">
        <State name="Normal">{tool}</State>
        <State name="Hover" show="hover">
          {tool}
        </State>
        <State name="Focus" show="focus">
          {tool}
        </State>
        <State name="On">
          <Tool isOn />
        </State>
        <State name="Unavailable">
          <Tool whyNot="Draw a sketch first." />
        </State>
      </Piece>
      <Piece name="FlapOut">
        <State name="Normal">{flapOut()}</State>
        <State name="Hover" show="hover">
          {flapOut()}
        </State>
        <State name="Focus" show="focus">
          {flapOut()}
        </State>
        <State name="One of its tools is in use">{flapOut("Revolve")}</State>
        <State name="All of its tools are grey">{flapOut(undefined, true)}</State>
      </Piece>
      <Piece name="LabelledRow, TextField and NumberField">
        <State name="Normal">{field}</State>
        <State name="Focus" show="focus">
          {field}
        </State>
        <State name="Error">
          <NumberField
            label="Distance"
            value=""
            problem="Type a number or a formula."
            onChange={nothing}
          />
        </State>
        <State name="Empty">
          <TextField
            label="Description"
            value=""
            placeholder="Add a description"
            onChange={nothing}
          />
        </State>
      </Piece>
      <Piece name="ListRow">
        <State name="Normal">{row}</State>
        <State name="Hover" show="hover">
          {row}
        </State>
        <State name="Focus" show="focus">
          {row}
        </State>
        <State name="Selected">
          <ListRow isSelected icon="sketch" name="Sketch 1" onClick={nothing} />
        </State>
        <State name="In a group">
          <ListRow isHeading icon="part" name="Plate" onClick={nothing} />
          <ListRow
            depth={1}
            isRelated
            icon="sketch"
            name="Made what is selected"
            onClick={nothing}
          />
          <ListRow
            depth={1}
            icon="extrude"
            name="Extrude 1"
            problems={["Draw a closed outline first."]}
            onClick={nothing}
          />
          <ListRow
            depth={1}
            icon="sketch"
            name="Sketch 2"
            detail="Also used by Lid"
            problems={["Its face is gone."]}
            fix={{ name: "Pick again", run: nothing }}
            onClick={nothing}
          />
          <ListRow
            depth={1}
            icon="group"
            name="Holes"
            flags={2}
            fold={{ isFolded: true, onFold: nothing }}
            onClick={nothing}
          />
          <ListRow depth={1} isDoomed icon="hole" name="About to be deleted" onClick={nothing} />
        </State>
      </Piece>
      <Piece name="Button">
        <State name="Normal">{buttons}</State>
        <State name="Hover" show="hover">
          {buttons}
        </State>
        <State name="Focus" show="focus">
          {buttons}
        </State>
      </Piece>
      <Piece name="ToolPanel, EmptyState and Tip">
        <State name="New">{panel({ run: nothing })}</State>
        <State name="Unfinished">{panel({ run: nothing, whyNot: "Type a distance." })}</State>
        <State name="Changing one">{panel()}</State>
        <State name="EmptyState">
          <EmptyState title="No parts yet">Parts will be listed here.</EmptyState>
        </State>
        <State name="Tip">
          <div className="rounded-float bg-tip px-3.5 py-3 text-on-tip">
            <TipCard
              name="Extrude"
              shortcut="E"
              whyNot="Draw a sketch first."
              help="Pushes a sketch out into a solid."
            />
          </div>
        </State>
      </Piece>
      <Piece name="Colors">
        {colors.map((names) => (
          <div key={names[0]} className="flex flex-wrap gap-2">
            {names.map((name) => (
              <div key={name} className="w-20 text-small text-muted">
                <div
                  className="h-control rounded-control border border-border"
                  style={{ background: `var(--color-${name})` }}
                />
                {name}
              </div>
            ))}
          </div>
        ))}
      </Piece>
    </main>
  );
}
