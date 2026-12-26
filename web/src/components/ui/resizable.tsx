import {
  Group,
  Panel,
  type PanelProps,
  Separator,
  type SeparatorProps,
} from "react-resizable-panels";

export const ResizablePanelGroup = Group;
export const ResizablePanel = Panel;
export type { PanelProps };

export function ResizableHandle(props: SeparatorProps) {
  return (
    <Separator
      className="w-1 bg-gap hover:bg-accent aria-[orientation=horizontal]:h-1 aria-[orientation=horizontal]:w-full"
      {...props}
    />
  );
}
