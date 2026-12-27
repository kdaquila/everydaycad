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
      className="h-bar-line rounded-control px-2.5 hover:bg-raised aria-expanded:bg-raised"
      {...props}
    />
  );
}
