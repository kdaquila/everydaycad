import { DropdownMenuItem } from "@/components/ui/dropdown-menu";

import { Icon, type IconName } from "./Icon";
import { Tip, type TipText } from "./Tip";

/** A line in a menu. When it can't be used it goes grey and says why, and clicking it changes nothing. */
export function MenuAction({
  icon,
  name,
  shortcut,
  detail,
  help,
  whyNot,
  isOn,
  tipSide = "right",
  onClick,
}: TipText & {
  icon: IconName;
  /** More about it, in small text at the end, such as the folder that a file is in. */
  detail?: string;
  isOn?: boolean;
  tipSide?: "left" | "right";
  onClick: () => void;
}) {
  const item = (
    <DropdownMenuItem closeOnClick={!whyNot} onClick={() => !whyNot && onClick()}>
      <Icon name={icon} />
      <span className="truncate">{name}</span>
      <span className="ml-auto pl-3.5 text-small text-muted group-data-highlighted:text-current">
        {isOn && "✓ "}
        {shortcut}
        {detail && (
          <span className="block max-w-40 truncate">
            <span className="sr-only">, in </span>
            {detail}
          </span>
        )}
      </span>
    </DropdownMenuItem>
  );
  // A name that someone chose can be cut short, and is then all there on hover.
  return whyNot || help || name.length > 40 ? (
    <Tip {...{ name, shortcut, help, whyNot }} side={tipSide}>
      {item}
    </Tip>
  ) : (
    item
  );
}
