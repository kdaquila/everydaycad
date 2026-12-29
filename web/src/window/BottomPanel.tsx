import { ResizablePanel } from "@/components/ui/resizable";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { bringToFront, showPanel, useWindow } from "@/state/window";

import { FoldButton } from "./FoldButton";
import { PanelBody, panels } from "./panels";
import { usePlace } from "./usePlace";

/** The place under the view, with a tab for each of its panels. */
export function BottomPanel() {
  const { isOpen, props } = usePlace("bottom");
  const tabs = useWindow((state) => state.tabs);
  const front = useWindow((state) => state.front);
  return (
    <ResizablePanel {...props}>
      <Tabs value={front} onValueChange={bringToFront} className="flex h-full flex-col">
        <div className="@container flex h-tool shrink-0 bg-tabs">
          <TabsList aria-label="Panels at the bottom">
            {tabs.map((name) => (
              // A click also unfolds them.
              <TabsTrigger key={name} value={name} onClick={() => showPanel(name)}>
                {panels[name].title}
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
