import { Tabs as TabsPrimitive } from "@base-ui/react/tabs";
import { cn } from "cn";

export const Tabs = TabsPrimitive.Root;
export const TabsContent = TabsPrimitive.Panel;

export function TabsList(props: TabsPrimitive.List.Props) {
  return (
    <TabsPrimitive.List
      activateOnFocus
      className="flex h-full min-w-0"
      // They are shortcuts elsewhere, which would also run on the first or the last tab.
      onKeyDown={(event) => {
        if (event.key === "Home" || event.key === "End") event.preventDefault();
      }}
      {...props}
    />
  );
}

export function TabsTrigger({
  className,
  ...props
}: TabsPrimitive.Tab.Props & { className?: string }) {
  return (
    <TabsPrimitive.Tab
      className={cn(
        "h-full min-w-0 truncate px-1.5 text-muted hover:text-text data-active:bg-surface data-active:text-text @xs:px-3",
        className,
      )}
      {...props}
    />
  );
}
