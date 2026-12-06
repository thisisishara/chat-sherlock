"use client";

import { SearchIcon } from "lucide-react";
import { Button } from "@/components/ui/button";

/** Opens the ⌘K palette (scoped to the current chat by default). */
export function SearchButton() {
  return (
    <Button variant="outline" onClick={() => window.dispatchEvent(new Event("open-quick-search"))}>
      <SearchIcon /> Search <kbd className="ml-1 rounded border px-1 text-[10px] text-muted-foreground">⌘K</kbd>
    </Button>
  );
}
