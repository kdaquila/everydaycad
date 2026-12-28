import { Dialog } from "@base-ui/react/dialog";
import { Command as CommandPrimitive } from "cmdk";

export function CommandDialog({
  title,
  isWide,
  children,
  ...props
}: Omit<Dialog.Root.Props, "children"> & {
  title: string;
  isWide?: boolean;
  children: React.ReactNode;
}) {
  return (
    <Dialog.Root {...props}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40" />
        <Dialog.Popup
          // The view gets the keyboard back, not the menu's button that opened this.
          finalFocus={false}
          className={`${isWide ? "top-1/12 w-170" : "top-1/6 w-115"} fixed left-1/2 z-50 max-w-[calc(100vw-2rem)] -translate-x-1/2 rounded-float bg-float p-2 shadow-float outline-none`}
        >
          <Dialog.Title className="sr-only">{title}</Dialog.Title>
          {children}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export const Command = CommandPrimitive;

export function CommandInput(props: React.ComponentProps<typeof CommandPrimitive.Input>) {
  return (
    <CommandPrimitive.Input
      className="h-11 w-full rounded-control border border-accent bg-input px-3 text-large placeholder:text-unavailable"
      {...props}
    />
  );
}

export function CommandList(props: React.ComponentProps<typeof CommandPrimitive.List>) {
  return (
    <CommandPrimitive.List
      className="mt-1.5 max-h-80 scroll-py-1 overflow-y-auto outline-none"
      {...props}
    />
  );
}

export function CommandItem(props: React.ComponentProps<typeof CommandPrimitive.Item>) {
  return (
    <CommandPrimitive.Item
      className="group flex h-tool cursor-pointer items-center gap-2.5 rounded-control px-2.5 data-unavailable:text-unavailable data-[selected=true]:bg-accent data-[selected=true]:text-on-accent"
      {...props}
    />
  );
}

export function CommandEmpty(props: React.ComponentProps<typeof CommandPrimitive.Empty>) {
  return <CommandPrimitive.Empty className="px-2.5 py-2 text-muted" {...props} />;
}
