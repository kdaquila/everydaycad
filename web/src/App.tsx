import { useEffect } from "react";

import { finishField, hasUnusableText, onAction, onClick, onKeyDown } from "@/commands/shortcuts";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { TooltipProvider } from "@/components/ui/tooltip";
import { PlaneTool } from "@/plane/PlaneTool";
import { useServer } from "@/server/store";
import { SketchOverlay } from "@/sketch/SketchOverlay";
import { SketchPanel } from "@/sketch/SketchPanel";
import { hasDraft } from "@/state/window";
import { ViewCube } from "@/view/ViewCube";
import { Viewport } from "@/view/Viewport";
import { CommandSearch } from "@/window/CommandSearch";
import { FileDialog } from "@/window/FileDialog";
import { Footer } from "@/window/Footer";
import { HistoryPanel } from "@/window/HistoryPanel";
import { ModelPanel } from "@/window/ModelPanel";
import { NoticeBar } from "@/window/NoticeBar";
import { PickAgainTool } from "@/window/PickAgainTool";
import { SidePanel } from "@/window/SidePanel";
import { SidesDialog } from "@/window/SidesDialog";
import { ToolsPanel } from "@/window/ToolsPanel";
import { TopBar } from "@/window/TopBar";
import { VariablesPanel } from "@/window/VariablesPanel";
import { VariableTool } from "@/window/VariableTool";
import { ViewBar } from "@/window/ViewBar";

/** Leaving the page would lose work that isn't saved, so the browser asks first. */
function askBeforeLeaving(event: BeforeUnloadEvent) {
  finishField();
  if (hasDraft() || hasUnusableText() || !useServer.getState().saved) event.preventDefault();
}

export function App() {
  useEffect(() => {
    const listeners = new AbortController();
    const { signal } = listeners;
    // Capturing, so the old message is gone before the action can leave a new one.
    window.addEventListener("keydown", onAction, { signal, capture: true });
    window.addEventListener("pointerdown", onAction, { signal, capture: true });
    window.addEventListener("keydown", onKeyDown, { signal });
    window.addEventListener("click", onClick, { signal });
    window.addEventListener("beforeunload", askBeforeLeaving, { signal });
    return () => listeners.abort();
  }, []);

  return (
    <TooltipProvider delay={500}>
      <div className="flex h-full flex-col">
        <TopBar />
        <ResizablePanelGroup className="min-h-0 flex-1">
          <SidePanel name="tools" title="Tools" size={176} minSize={150}>
            <ToolsPanel />
          </SidePanel>
          <ResizableHandle />
          <ResizablePanel minSize={200}>
            <ResizablePanelGroup orientation="vertical">
              <ResizablePanel minSize={120}>
                <main className="relative h-full overflow-hidden">
                  <Viewport />
                  <SketchOverlay />
                  <div className="pointer-events-none absolute top-2 right-2 flex flex-col items-end gap-2 pl-2 *:pointer-events-auto">
                    <ViewBar />
                    <ViewCube />
                  </div>
                  <div className="pointer-events-none absolute inset-x-2.5 bottom-2.5 flex flex-col gap-2">
                    <NoticeBar />
                    <Footer />
                  </div>
                </main>
              </ResizablePanel>
              <ResizableHandle />
              <SidePanel name="variables" title="Variables" size={230} minSize={120}>
                <VariablesPanel />
              </SidePanel>
            </ResizablePanelGroup>
          </ResizablePanel>
          <ResizableHandle />
          <SidePanel name="model" title="Model" size={250} minSize={180}>
            <ResizablePanelGroup orientation="vertical">
              <ResizablePanel minSize={120}>
                <div className="h-full overflow-auto">
                  <ModelPanel />
                </div>
              </ResizablePanel>
              <ResizableHandle />
              <SidePanel name="history" title="History" size={300} minSize={120}>
                <HistoryPanel />
              </SidePanel>
            </ResizablePanelGroup>
          </SidePanel>
        </ResizablePanelGroup>
      </div>
      <SketchPanel />
      <PlaneTool />
      <VariableTool />
      <PickAgainTool />
      <CommandSearch />
      <FileDialog />
      <SidesDialog />
    </TooltipProvider>
  );
}
