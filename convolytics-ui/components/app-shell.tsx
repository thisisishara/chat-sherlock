"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { FolderKanban, SlidersHorizontal, Wallet, Sparkles } from "lucide-react";

import { Hint } from "@/components/hint";
import { cn } from "@/lib/utils";

const NAV = [
  { href: "/", label: "Projects", hint: "Manage conversation analysis projects", icon: FolderKanban },
  { href: "/settings/", label: "Providers", hint: "Configure OpenAI, Anthropic, Gemini, and OpenRouter", icon: SlidersHorizontal },
  { href: "/usage/", label: "Usage", hint: "Token spend and project cost", icon: Wallet },
];

export function AppShell({
  children,
  sidebar,
}: {
  children: React.ReactNode;
  sidebar?: React.ReactNode;
}) {
  const pathname = usePathname();
  const onProject = pathname?.startsWith("/project");

  return (
    <div className="flex min-h-screen bg-background">
      {onProject && sidebar ? (
        sidebar
      ) : (
        <aside className="flex w-60 shrink-0 flex-col border-r bg-sidebar">
          <div className="flex items-center gap-3 border-b px-4 py-4">
            <div className="flex size-9 items-center justify-center rounded-xl bg-primary text-primary-foreground">
              <Sparkles className="size-4" />
            </div>
            <div>
              <p className="text-sm font-semibold tracking-tight">Convolytics</p>
              <p className="text-xs text-muted-foreground">Conversation intelligence</p>
            </div>
          </div>
          <nav className="flex flex-1 flex-col gap-1 p-3">
            {NAV.map((item) => {
              const active =
                item.href === "/"
                  ? pathname === "/" || pathname === ""
                  : pathname?.startsWith(item.href.replace(/\/$/, ""));
              const Icon = item.icon;
              return (
                <Hint key={item.href} label={item.hint} side="right">
                  <Link
                    href={item.href}
                    className={cn(
                      "flex w-full cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-sm transition-colors",
                      active
                        ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground"
                        : "text-muted-foreground hover:bg-sidebar-accent/70 hover:text-foreground"
                    )}
                  >
                    <Icon className="size-4" />
                    {item.label}
                  </Link>
                </Hint>
              );
            })}
          </nav>
        </aside>
      )}
      <main className="flex min-w-0 flex-1 flex-col">{children}</main>
    </div>
  );
}
