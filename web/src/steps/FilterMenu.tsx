import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { EcadDocument } from "@/format";
import { useList } from "@/list/state";
import { Icon, type IconName } from "@/pieces/Icon";
import { MenuAction } from "@/pieces/MenuAction";

import { type Filter, filteredPart, filterIn, partFilter } from "./rows";

const KINDS: { filter: Filter; name: string; icon: IconName }[] = [
  { filter: "all", name: "All steps", icon: "steps" },
  { filter: "sketches", name: "Sketches", icon: "sketch" },
  { filter: "construction", name: "Construction", icon: "plane" },
];

const show = (filter: Filter) => useList.setState({ filter });

/** Chooses which steps show: all, one kind, or those of a part. */
export function FilterMenu({ document }: { document: EcadDocument }) {
  const filter = filterIn(
    document,
    useList((state) => state.filter),
  );
  const kind = KINDS.find((each) => each.filter === filter);
  const shown = kind ?? { name: filteredPart(document, filter)?.name ?? "", icon: "part" as const };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button className="min-w-32 shrink" aria-label={`Steps that show: ${shown.name}`} />
        }
      >
        <Icon name={shown.icon} />
        <span className="truncate">{shown.name}</span>
        <Icon name="down" />
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        {KINDS.map((each) => (
          <MenuAction
            key={each.filter}
            icon={each.icon}
            name={each.name}
            isOn={each.filter === filter}
            onClick={() => show(each.filter)}
          />
        ))}
        {document.parts.length > 0 && (
          <DropdownMenuGroup label="Steps that a part needs">
            {document.parts.map(({ id, name }) => (
              <MenuAction
                key={id}
                icon="part"
                name={name}
                isOn={partFilter(id) === filter}
                onClick={() => show(partFilter(id))}
              />
            ))}
          </DropdownMenuGroup>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
