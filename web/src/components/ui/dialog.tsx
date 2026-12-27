import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";

import { Icon } from "@/pieces/Icon";

import { Button } from "./button";

/** A large window over the page, to look at something. Esc and a click beside it close it. */
export function WideDialog({
  title,
  children,
  ...props
}: Omit<DialogPrimitive.Root.Props, "children"> & { title: string; children: React.ReactNode }) {
  return (
    <DialogPrimitive.Root {...props}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Backdrop className="fixed inset-0 z-40" />
        <DialogPrimitive.Popup
          finalFocus={false}
          className="fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100vh-2rem)] w-300 max-w-[calc(100vw-2rem)] -translate-1/2 flex-col overflow-hidden rounded-float bg-float shadow-float outline-none"
        >
          <header className="flex h-tool shrink-0 items-center justify-between bg-input pl-3">
            <DialogPrimitive.Title className="font-semibold">{title}</DialogPrimitive.Title>
            <DialogPrimitive.Close render={<Button size="icon" aria-label="Close" />}>
              <Icon name="close" />
            </DialogPrimitive.Close>
          </header>
          <div className="min-h-0 overflow-y-auto p-3">{children}</div>
        </DialogPrimitive.Popup>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

/** A small window with a question. Esc and a click beside it leave everything as it was. */
export function AskDialog({
  title,
  children,
  ...props
}: Omit<DialogPrimitive.Root.Props, "children"> & { title: string; children: React.ReactNode }) {
  return (
    <DialogPrimitive.Root {...props}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Backdrop className="fixed inset-0 z-40" />
        <DialogPrimitive.Popup
          finalFocus={false}
          className="fixed top-1/3 left-1/2 z-50 w-90 max-w-[calc(100vw-2rem)] -translate-1/2 overflow-hidden rounded-float bg-float shadow-float outline-none"
        >
          <header className="flex h-tool items-center bg-input px-3">
            <DialogPrimitive.Title className="truncate font-semibold">
              {title}
            </DialogPrimitive.Title>
          </header>
          <div className="p-3 wrap-anywhere">{children}</div>
        </DialogPrimitive.Popup>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
