"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

const items = [
  { href: "/", label: "Library" },
  { href: "/import", label: "Import" },
  { href: "/ask", label: "Ask" },
  { href: "/admin/users", label: "Admin", admin: true },
  { href: "/settings", label: "Settings" },
];

export function SidebarNav({ admin }: { admin: boolean }) {
  const pathname = usePathname();
  return (
    <nav className="flex flex-col gap-1">
      {items
        .filter((i) => !i.admin || admin)
        .map((i) => {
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
