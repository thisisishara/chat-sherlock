"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ExternalLinkIcon } from "lucide-react";
import { cn } from "@/lib/utils";

const items = [
  { href: "/", label: "Library" },
  { href: "/import", label: "Import" },
  { href: "/ask", label: "Ask" },
  { href: "/admin/users", label: "Admin", admin: true },
  { href: "/settings", label: "Settings" },
  { href: "/docs", label: "Docs", newTab: true },
];

export function SidebarNav({ admin }: { admin: boolean }) {
  const pathname = usePathname();
  return (
    <nav className="flex flex-col gap-1">
      {items
        .filter((i) => !i.admin || admin)
        .map((i) => {
          if ("newTab" in i)
            return (
              <a key={i.href} href={i.href} target="_blank" rel="noopener" className="flex items-center justify-between rounded-lg px-3 py-2 text-sm text-muted-foreground hover:bg-muted/60">
                {i.label}
                <ExternalLinkIcon className="size-3.5" aria-label="opens in a new tab" />
              </a>
            );
          const active = i.href === "/" ? pathname === "/" : pathname.startsWith(i.href.split("/").slice(0, 2).join("/"));
          return (
            <Link
              key={i.href}
              href={i.href}
              className={cn(
                "rounded-lg px-3 py-2 text-sm",
                active ? "bg-muted font-semibold text-foreground" : "text-muted-foreground hover:bg-muted/60",
              )}
            >
              {i.label}
            </Link>
          );
        })}
    </nav>
  );
}
