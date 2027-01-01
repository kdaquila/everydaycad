import { Menubar as MenubarPrimitive } from "@base-ui/react/menubar";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export function Menubar(props: MenubarPrimitive.Props) {
  return <MenubarPrimitive className="flex" {...props} />;
}

export const MenubarMenu = DropdownMenu;
export const MenubarContent = DropdownMenuContent;

export function MenubarTrigger(props: React.ComponentProps<typeof DropdownMenuTrigger>) {
  return (
    <DropdownMenuTrigger
      className="h-control rounded-control px-2.5 max-sm:px-2 hover:bg-raised aria-expanded:bg-raised"
      {...props}
    />
  );
}
