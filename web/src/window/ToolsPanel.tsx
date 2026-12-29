import { useRef } from "react";

import { commandOf } from "@/commands/commands";
import { TOOL_SECTIONS, type ToolSection } from "@/commands/toolPlaces";
import { FlapOut } from "@/pieces/FlapOut";
import { ToolGroup } from "@/pieces/ToolButton";
import { isShown, placeOf, useWindow } from "@/state/window";

import { CommandButton } from "./CommandButton";
import { CommandMenuItem } from "./CommandMenuItem";
import { useAnswer } from "./useCommandState";

/** The row at the end of a section, with the tools that aren't in the column. */
function SectionFlapOut({
  section: { title, column, flapOut },
  panel,
}: {
  section: ToolSection;
  panel: () => Element | null | undefined;
}) {
  const place = useWindow((state) => placeOf("tools", state));
  const isSeen = useWindow((state) => isShown("tools", state));
  const inUse = useAnswer(
    () =>
      flapOut.map(commandOf).find(({ isOn, isAboutSelected }) => !isAboutSelected && isOn?.())
        ?.name,
  );
  const areAllGrey = useAnswer(() => flapOut.map(commandOf).every(({ whyNot }) => whyNot?.()));
  const side = place === "right" || place === "under" ? "left" : "right";
  return (
    <FlapOut
      key={String(isSeen)} // Closes it when the panel folds, as there is no row to be beside then.
      {...(column.length
        ? { icon: "more", name: "More", label: `More in ${title}` }
        : { icon: commandOf(flapOut[0]!).icon, name: title })}
      inUse={inUse}
      areAllGrey={areAllGrey}
      side={side}
      // At the bottom, there is nothing beside the panel.
      panel={place === "bottom" ? undefined : panel}
    >
      {flapOut.map((id) => (
        <CommandMenuItem key={id} command={commandOf(id)} tipSide={side} />
      ))}
    </FlapOut>
  );
}

/** The most used tools, and the others behind a row that opens beside them. The rest are in the menus. */
export function ToolsPanel() {
  const tools = useRef<HTMLDivElement>(null);
  /** The box that scrolls, so that a flap-out stays clear of its scrollbar. */
  const panel = () => tools.current?.parentElement;
  return (
    <div
      ref={tools}
      className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,10rem),1fr))] gap-x-3 px-2 pb-3"
    >
      {TOOL_SECTIONS.map((section) => (
        <section key={section.title} aria-label={section.title}>
          {section.column.length ? (
            <h3 className="px-0.5 pt-2.5 pb-1.5 text-small font-medium text-muted">
              {section.title}
            </h3>
          ) : (
            <div className="h-2.5" />
          )}
          <ToolGroup vertical>
            {section.column.map((id) => (
              <CommandButton key={id} id={id} />
            ))}
            {section.flapOut.length > 0 && <SectionFlapOut section={section} panel={panel} />}
          </ToolGroup>
        </section>
      ))}
    </div>
  );
}
