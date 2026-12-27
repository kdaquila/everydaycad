import { cn } from "cn";

import { ResizablePanel } from "@/components/ui/resizable";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { bringToFront, showPanel, useWindow } from "@/state/window";

import { FoldButton } from "./FoldButton";
import { PanelBody, panels, useTitleOf } from "./panels";
import { usePlace } from "./usePlace";

/** The place under the view, with a tab for each of its panels. */
export function BottomPanel() {
  const { isOpen, props } = usePlace("bottom");
  const tabs = useWindow((state) => state.tabs);
  const front = useWindow((state) => state.front);
  const titleOf = useTitleOf();
  return (
    <ResizablePanel {...props}>
      <Tabs value={front} onValueChange={bringToFront} className="flex h-full flex-col">
        <div className="@container flex h-tool shrink-0 bg-tabs">
          <TabsList aria-label="Panels at the bottom">
            {tabs.map((name) => (
              <TabsTrigger
                key={name}
                value={name}
                // Without room for all of them, one that has something to say stays whole.
                className={cn(titleOf(name) !== panels[name].title && "shrink-0")}
                // This also unfolds them.
                onClick={() => showPanel(name)}
              >
                {titleOf(name)}
              </TabsTrigger>
            ))}
          </TabsList>
          <FoldButton place="bottom" title={panels[front].title} isOpen={isOpen} />
        </div>
        {tabs.map((name) => (
          // The others are only hidden, so what was typed there stays.
          <TabsContent
            key={name}
            value={name}
            keepMounted
            hidden={!isOpen || name !== front}
            className="min-h-0 flex-1"
          >
            <PanelBody name={name} />
          </TabsContent>
        ))}
      </Tabs>
    </ResizablePanel>
  );
}
