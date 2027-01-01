import { useEffect } from "react";

import { CameraLabel } from "@/cameras/CameraLabel";
import { PictureEdge } from "@/cameras/PictureEdge";
import { finishField, hasUnusableText, onAction, onClick, onKeyDown } from "@/commands/shortcuts";
import { CombineTool } from "@/combining/CombineTool";
import { ResizableHandle, ResizablePanel } from "@/components/ui/resizable";
import { TooltipProvider } from "@/components/ui/tooltip";
import { BlendTool } from "@/blend/BlendTool";
import { DeleteTool } from "@/deleting/DeleteTool";
import { ExportTool } from "@/export/ExportTool";
import { ImportTool } from "@/importing/ImportTool";
import { DuplicateTool } from "@/duplicating/DuplicateTool";
import { InsertTool } from "@/inserting/InsertTool";
import { ExtrudeTool } from "@/extrude/ExtrudeTool";
import { HoleTool } from "@/hole/HoleTool";
import { QuickTool } from "@/quick/QuickTool";
import { JointTool } from "@/joint/JointTool";
import { GroupTool } from "@/grouping/GroupTool";
import { browser } from "@/leaving/folders";
import { isBringing } from "@/sketch/bringing/state";
import { isPanelWaiting } from "@/saving/panels";
import * as files from "@/state/file";
import { DraftDialog } from "@/leaving/LeavingDialog";
import { ThingMenu } from "@/list/ThingMenu";
import { DeleteMaterial } from "@/material/DeleteMaterial";
import { MaterialPopup } from "@/material/MaterialField";
import { PartsPanel } from "@/material/PartsPanel";
import { MoveControls } from "@/move/MoveControls";
import { RenderBar, RenderView } from "@/render/RenderView";
import { useRender } from "@/render/state";
import { PlaneTool } from "@/plane/PlaneTool";
import { SectionTool } from "@/section/SectionTool";
import { LoftTool } from "@/loft/LoftTool";
import { ArrayTool } from "@/array/ArrayTool";
import { MirrorTool } from "@/mirror/MirrorTool";
import { ShellTool } from "@/shell/ShellTool";
import { ThreadTool } from "@/thread/ThreadTool";
import { keepUpWithLeftOut } from "@/hiding/keepUp";
import { keepLeftOn } from "@/model/leftOn";
import { useServer } from "@/server/store";
import { isAdding } from "@/sketch/adding";
import { useSizing } from "@/sketch/dimensions/sizing";
import { SelectionPanel } from "@/sketch/selected/SelectionPanel";
import { SketchOverlay } from "@/sketch/SketchOverlay";
import { SketchPanel } from "@/sketch/SketchPanel";
import { hasUnsavedDraft } from "@/state/file";
import { useWindow } from "@/state/window";
import { ViewCube } from "@/view/ViewCube";
import { Viewport } from "@/view/Viewport";
import { BottomPanel } from "@/window/BottomPanel";
import { CommandSearch } from "@/window/CommandSearch";
import { FileDialog } from "@/window/FileDialog";
import { Footer } from "@/window/Footer";
import { LayoutDialog } from "@/window/LayoutDialog";
import { OutdatedDialog } from "@/window/OutdatedDialog";
import { LEAST_HEIGHT, PanelGroup, VIEW_WIDTH } from "@/window/PanelGroup";
import { PanelBody, PanelContents } from "@/window/panels";
import { PickAgainTool } from "@/window/PickAgainTool";
import { ScriptBorder } from "@/window/ScriptAtWork";
import { SidePanel } from "@/window/SidePanel";
import { SettingsDialog } from "@/window/SettingsDialog";
import { SidesDialog } from "@/window/SidesDialog";
import { TopBar } from "@/window/TopBar";
import { VariableTool } from "@/window/VariableTool";
import { ViewBar } from "@/window/ViewBar";

keepLeftOn();
keepUpWithLeftOut();

/** Leaving the page would lose work that isn't saved, so the browser asks first. */
function askBeforeLeaving(event: BeforeUnloadEvent) {
  finishField();
  files.finish();
  // The lines of a drawing that is being brought in aren't in the file yet.
  const isTyping = isBringing() || isPanelWaiting() || hasUnusableText();
  // A size that was just typed is tried first, and saved after that.
  const isTrying = isAdding() || useSizing.getState().box !== undefined;
  // The server keeps a draft while it runs, but nobody finds it there after closing the page for good.
  const isLosing = hasUnsavedDraft() && !browser.isReloading;
  if (isTyping || isTrying || !useServer.getState().saved || isLosing) event.preventDefault();
  browser.isReloading = false; // People can choose to stay after all.
}

export function App() {
  const shows = useWindow((state) => state.shows);
  const isRendering = useRender((state) => state.render !== undefined);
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
        <PanelGroup className="min-h-0 flex-1">
          <SidePanel side="left">
            <PanelBody name={shows.left} />
          </SidePanel>
          <ResizableHandle />
          <ResizablePanel minSize={VIEW_WIDTH}>
            <PanelGroup orientation="vertical">
              <ResizablePanel minSize={LEAST_HEIGHT}>
                <main className="relative h-full overflow-hidden">
                  <Viewport />
                  <RenderView />
                  <PictureEdge />
                  <ScriptBorder />
                  <SketchOverlay />
                  <MoveControls />
                  <div className="pointer-events-none absolute inset-x-2 top-2 flex flex-col items-end gap-2 *:pointer-events-auto">
                    {/* The name of a camera is in the middle, or as near to it as the menus let it. */}
                    <div className="pointer-events-none! grid w-full grid-cols-[minmax(0,1fr)_minmax(0,auto)_minmax(max-content,1fr)] gap-2 *:pointer-events-auto">
                      <div className="col-start-2 min-w-0">
                        <CameraLabel />
                      </div>
                      <div className="col-start-3 justify-self-end">
                        <ViewBar />
                      </div>
                    </div>
                    {isRendering ? <RenderBar /> : <ViewCube />}
                  </div>
                  <Footer />
                </main>
              </ResizablePanel>
              <ResizableHandle />
              <BottomPanel />
            </PanelGroup>
          </ResizablePanel>
          <ResizableHandle />
          <SidePanel side="right">
            <PanelGroup orientation="vertical">
              <ResizablePanel minSize={LEAST_HEIGHT}>
                <PanelBody name={shows.right} />
              </ResizablePanel>
              {shows.under && (
                <>
                  <ResizableHandle />
                  <SidePanel side="under">
                    <PanelBody name={shows.under} />
                  </SidePanel>
                </>
              )}
            </PanelGroup>
          </SidePanel>
        </PanelGroup>
      </div>
      <PanelContents />
      <SketchPanel />
      <SelectionPanel />
      <PartsPanel />
      <MaterialPopup />
      <ThingMenu />
      <PlaneTool />
      <VariableTool />
      <PickAgainTool />
      <ExtrudeTool />
      <BlendTool />
      <ShellTool />
      <ThreadTool />
      <ArrayTool />
      <MirrorTool />
      <LoftTool />
      <CombineTool />
      <HoleTool />
      <QuickTool />
      <JointTool />
      <GroupTool />
      <SectionTool />
      <DeleteTool />
      <DeleteMaterial />
      <ExportTool />
      <ImportTool />
      <InsertTool />
      <DuplicateTool />
      <CommandSearch />
      <FileDialog />
      <SidesDialog />
      <SettingsDialog />
      <LayoutDialog />
      <DraftDialog />
      <OutdatedDialog />
    </TooltipProvider>
  );
}
