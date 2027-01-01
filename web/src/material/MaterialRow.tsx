import { cn } from "cn";
import { type KeyboardEvent, memo, type MouseEvent, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import type { EcadFile, Material } from "@/format";
import { Icon } from "@/pieces/Icon";
import { Tip } from "@/pieces/Tip";
import { changeMaterial } from "@/state/file";
import { familyOf, lookOf, materialName, ownMaterial, rebaseMaterial } from "@/state/materials";

import { Ball } from "./Ball";
import { ColorCell, NameCell } from "./cells";
import { count } from "./chosen";
import { BaseButton } from "./MaterialPicker";

/** Gone in a narrow panel, where the menu of the row has it. */
export const WIDE = "@max-3xl:hidden";
/**
 * This has no width there, but it isn't gone: the menu still presses what is in it, and that opens where
 * the row is.
 */
export const PRESSED =
  "@max-3xl:w-0 @max-3xl:p-0 @max-3xl:*:invisible @max-3xl:*:absolute @max-3xl:*:bottom-0 @max-3xl:*:left-8 @max-3xl:*:w-40 @max-sm:absolute";
/** In a very narrow one, a row has two lines. */
export const LINES =
  "@max-sm:grid @max-sm:grid-cols-[minmax(0,1fr)_--spacing(26)_--spacing(8)] @max-sm:items-center";

/** What the table does with its rows. It is always the same, so that only rows that change are drawn again. */
export interface RowActions {
  onAim: (material: Material, isOn: boolean) => void;
  onFocus: (material: Material, isOn: boolean) => void;
  onClick: (material: Material) => void;
  onKey: (material: Material, event: KeyboardEvent<HTMLTableRowElement>) => void;
  onMenu: (material: Material, event: MouseEvent<HTMLElement>) => void;
  onApply: (material: Material) => void;
  onSelectParts: (material: Material) => void;
}

interface Props extends RowActions {
  file: EcadFile;
  material: Material;
  picture: string | undefined;
  /** How many parts have it, in the file and in the open document. */
  used: number;
  here: number;
  /** To how many parts the button applies it, or 0 if this row shows none. */
  applyTo: number;
  /** Whether all of those have it already. */
  isOnAll: boolean;
  isLit: boolean;
  isClicked: boolean;
  /** Whether Tab goes to this row. */
  isAt: boolean;
}

const Swatch = ({ name, color }: { name: string; color: string }) => (
  <span
    title={`${color}, which can’t be changed`}
    className="block h-5 w-11 rounded-control"
    style={{ background: color }}
  >
    <span className="sr-only">{`${name} color ${color}`}</span>
  </span>
);

function Cell({
  className,
  children,
  ...props
}: {
  className?: string;
  children?: ReactNode;
  "data-base"?: boolean;
}) {
  return (
    <td className={cn("px-1.5 py-0.5", className)} {...props}>
      {children}
    </td>
  );
}

/** What is in a popup of the row counts as in it for React, but isn't. */
const isIn = ({ currentTarget, target }: { currentTarget: Element; target: EventTarget }) =>
  target instanceof Node && currentTarget.contains(target);

/** A material in the table. One of your own is changed right in its cells. */
export const MaterialRow = memo(function MaterialRow(props: Props) {
  const { file, material, picture, used, here, applyTo, isOnAll, isLit, isClicked, isAt } = props;
  const own = ownMaterial(file, material);
  const name = materialName(file, material);
  const look = lookOf(file, material);
  const family = familyOf(material);
  // The arrow keys go from row to row, and Tab only through what is in this one.
  const tabIndex = isAt ? 0 : -1;
  return (
    <tr
      aria-label={name}
      aria-selected={isClicked}
      data-material={material}
      tabIndex={tabIndex}
      className={cn(
        "relative border-t border-raised",
        LINES,
        isClicked ? "bg-chosen" : isLit && "bg-raised/50",
      )}
      onPointerEnter={() => props.onAim(material, true)}
      onPointerLeave={() => props.onAim(material, false)}
      onFocus={() => props.onFocus(material, true)}
      onBlur={({ currentTarget, relatedTarget }) => {
        if (!currentTarget.contains(relatedTarget)) props.onFocus(material, false);
      }}
      onClick={(event) => {
        if (!isIn(event)) return;
        props.onClick(material);
        // After a click, the view has the keys, as everywhere.
        if (event.detail > 0 && document.activeElement === event.currentTarget)
          event.currentTarget.blur();
      }}
      onKeyDown={(event) => isIn(event) && props.onKey(material, event)}
      onContextMenu={(event) => isIn(event) && props.onMenu(material, event)}
    >
      <Cell className="@max-sm:col-span-2">
        <span className="flex items-center gap-1.5">
          <span className="shrink-0">
            <Ball isSmall picture={picture} color={look.color} />
          </span>
          {own ? (
            <NameCell own={own} tabIndex={tabIndex} />
          ) : (
            <span className="truncate px-1.5" title={name}>
              {name}
            </span>
          )}
        </span>
      </Cell>
      <Cell className={cn("truncate text-muted", WIDE)}>
        <span title={family}>{family}</span>
      </Cell>
      <Cell className={PRESSED} data-base>
        {own && (
          <BaseButton
            file={file}
            of={name}
            base={own.base}
            tabIndex={tabIndex}
            className="border-transparent hover:border-border"
            onPick={(base) => {
              if (base !== own.base) changeMaterial((now) => rebaseMaterial(now, material, base));
            }}
          />
        )}
      </Cell>
      {(["Simple", "Realistic"] as const).map((kind) => (
        <Cell key={kind} className={PRESSED}>
          {own ? (
            <ColorCell {...{ file, own, kind, tabIndex }} />
          ) : (
            <Swatch name={kind} color={kind === "Simple" ? look.shaded : look.color} />
          )}
        </Cell>
      ))}
      <Cell className="@max-sm:col-start-1 @max-sm:row-start-2 @max-sm:px-0">
        {used > 0 && (
          <Tip
            name={`Select ${count(here)}`}
            help={
              here === used
                ? undefined
                : `The other ${used - here} can’t be selected here. They are in other documents, or a part of something else by now.`
            }
            whyNot={
              here
                ? undefined
                : "None of them can be selected here. They are in other documents, or a part of something else by now."
            }
          >
            <button
              type="button"
              tabIndex={tabIndex}
              className="h-7 rounded-control px-1.5 whitespace-nowrap text-link tabular-nums hover:underline aria-disabled:text-muted aria-disabled:hover:no-underline"
              onClick={() => here > 0 && props.onSelectParts(material)}
            >
              {count(used)}
            </button>
          </Tip>
        )}
      </Cell>
      {/* Its place stays free, so nothing moves when it shows. */}
      <Cell className="@max-sm:col-span-2 @max-sm:col-start-2 @max-sm:row-start-2 @max-sm:h-8">
        {applyTo > 0 && (
          <Tip
            name={`Apply to ${count(applyTo)}`}
            whyNot={isOnAll ? "What is selected has it already." : undefined}
          >
            <Button
              variant="main"
              tabIndex={tabIndex}
              className="h-7 px-2"
              onClick={() => !isOnAll && props.onApply(material)}
            >
              Apply to {count(applyTo)}
            </Button>
          </Tip>
        )}
      </Cell>
      <Cell className="px-0 @max-sm:col-start-3 @max-sm:row-start-1">
        <Button
          size="icon"
          tabIndex={tabIndex}
          aria-label={`Menu of ${name}`}
          aria-haspopup="menu"
          onClick={(event) => props.onMenu(material, event)}
        >
          <Icon name="more" />
        </Button>
      </Cell>
    </tr>
  );
});
