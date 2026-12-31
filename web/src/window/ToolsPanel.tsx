import { cn } from "cn";
import { useRef } from "react";

import { commandOf, whyNotRun } from "@/commands/commands";
import { inGroups, type ToolSection } from "@/commands/toolPlaces";
import { DropdownMenuGroup, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { CustomizeBox } from "@/customizing/CustomizeBox";
import { firstTool } from "@/customizing/drag";
import { startCustomizing, useCustomizing } from "@/customizing/state";
import { CarriedTool, ToolList } from "@/customizing/ToolList";
import { useEscape } from "@/customizing/useEscape";
import { FlapOut } from "@/pieces/FlapOut";
import { MenuAction } from "@/pieces/MenuAction";
import { ToolGroup } from "@/pieces/ToolButton";
import { useTools } from "@/state/toolChoice";
import { isShown, placeOf, useWindow } from "@/state/window";

import { CommandButton } from "./CommandButton";
import { CommandMenuItem } from "./CommandMenuItem";
import { useAnswer } from "./useCommandState";

/** With more tools than this, a flap-out has two columns, so that all of them are in sight. */
const ONE_COLUMN = 15;

/** The last line of every flap-out. Only one section at a time can be customized. */
function CustomizeItem({ section, side }: { section: string; side: "left" | "right" }) {
  return (
    <MenuAction
      icon="grip"
      name="Customize"
      help="Choose which tools are always in sight, and their order."
      tipSide={side}
      onClick={() => startCustomizing(section)}
    />
  );
}

/** The row at the end of a section, with the tools that aren't in the column. */
function SectionFlapOut({
  section: { id: section, title, column, flapOut, groups },
  isCustomizing,
  panel,
}: {
  section: ToolSection;
  isCustomizing: boolean;
  panel: () => Element | null | undefined;
}) {
  const place = useWindow((state) => placeOf("tools", state));
  const isSeen = useWindow((state) => isShown("tools", state));
  const inUse = useAnswer(
    () =>
      flapOut.map(commandOf).find(({ isOn, isAboutSelected }) => !isAboutSelected && isOn?.())
        ?.name,
  );
  const areAllGrey = useAnswer(
    () => flapOut.length > 0 && !isCustomizing && flapOut.map(commandOf).every(whyNotRun),
  );
  const returnsFocus = useCustomizing((state) => state.endedByKeys);
  const side = place === "right" || place === "under" ? "left" : "right";
  return (
    <FlapOut
      // Closes it when the panel folds or goes elsewhere, as the row isn't where it was then.
      key={`${place} ${isSeen}`}
      {...(column.length
        ? { icon: "more", name: "More", label: `More in ${title}` }
        : { icon: commandOf(flapOut[0]!).icon, name: title })}
      inUse={inUse}
      areAllGrey={areAllGrey}
      side={side}
      // At the bottom, there is nothing beside the panel.
      panel={place === "bottom" ? undefined : panel}
      box={isCustomizing && isSeen ? <CustomizeBox section={section} /> : undefined}
      boxFocus={firstTool}
      returnsFocus={returnsFocus}
    >
      <div className={cn(flapOut.length > ONE_COLUMN && "gap-x-2 sm:columns-2")}>
        {inGroups(flapOut, groups).map(({ label, tools }) => (
          <DropdownMenuGroup key={label ?? ""} label={label}>
            {tools.map((id) => (
              <CommandMenuItem key={id} command={commandOf(id)} tipSide={side} />
            ))}
          </DropdownMenuGroup>
        ))}
      </div>
      {flapOut.length === 0 && (
        <p className="px-2 py-1.5 text-small text-muted">All of its tools are in sight.</p>
      )}
      <DropdownMenuSeparator />
      <CustomizeItem section={section} side={side} />
    </FlapOut>
  );
}

/** The most used tools, and the others behind a row that opens beside them. The rest are in the menus. */
export function ToolsPanel() {
  const tools = useRef<HTMLDivElement>(null);
  /** The box that scrolls, so that a flap-out stays clear of its scrollbar. */
  const panel = () => tools.current?.parentElement;
  const customized = useCustomizing((state) => state.section);
  const lists = useCustomizing((state) => state.lists);
  const sections = useTools((state) => state.sections);
  useEscape();
  return (
    <div
      ref={tools}
      data-tools-panel
      className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,10rem),1fr))] gap-x-3 px-2 pb-3"
    >
      {sections.map((kept) => {
        const isCustomizing = kept.id === customized;
        const section = isCustomizing ? { ...kept, ...lists } : kept;
        return (
          <section key={section.id} aria-label={section.title}>
            {section.column.length ? (
              <h3 className="px-0.5 pt-2.5 pb-1.5 text-small font-medium text-muted">
                {section.title}
              </h3>
            ) : (
              <div className="h-2.5" />
            )}
            <ToolGroup vertical>
              {isCustomizing ? (
                <ToolList list="column" />
              ) : (
                section.column.map((id) => <CommandButton key={id} id={id} />)
              )}
              <SectionFlapOut section={section} isCustomizing={isCustomizing} panel={panel} />
            </ToolGroup>
          </section>
        );
      })}
      <CarriedTool />
    </div>
  );
}
