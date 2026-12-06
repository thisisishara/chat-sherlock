"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";
import { DOC_NAV } from "./nav";

export function DocsNav() {
  const pathname = usePathname();
  return (
    <nav className="flex flex-col gap-1">
      {DOC_NAV.map((d) => {
        const href = `/docs/${d.slug}`;
        const active = pathname === href;
        return (
          <Link
            key={d.slug}
            href={href}
            className={cn("rounded-lg px-3 py-2 text-sm", active ? "bg-muted font-semibold text-foreground" : "text-muted-foreground hover:bg-muted/60")}
          >
            {d.title}
          </Link>
        );
      })}
    </nav>
  );
}
