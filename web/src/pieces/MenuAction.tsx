import { DropdownMenuItem } from "@/components/ui/dropdown-menu";

import { Icon, type IconName } from "./Icon";
import { Tip, type TipText } from "./Tip";

/** A line in a menu. When it can't be used it goes grey and says why, and clicking it changes nothing. */
export function MenuAction({
  icon,
  name,
  shortcut,
  help,
  whyNot,
  isOn,
  onClick,
}: TipText & { icon: IconName; isOn?: boolean; onClick: () => void }) {
  const item = (
    <DropdownMenuItem closeOnClick={!whyNot} onClick={() => !whyNot && onClick()}>
      <Icon name={icon} />
      {name}
      <span className="ml-auto pl-3.5 text-small text-muted group-data-highlighted:text-current">
        {isOn && "✓ "}
        {shortcut}
      </span>
    </DropdownMenuItem>
  );
  return whyNot || help ? (
    <Tip {...{ name, shortcut, help, whyNot }} side="right">
      {item}
    </Tip>
  ) : (
    item
  );
}
