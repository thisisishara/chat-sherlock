"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { notify } from "@/lib/notify";
import { ChevronRight, Cpu, MessageSquareDashed, Plus } from "lucide-react";

import { Hint } from "@/components/hint";
import { CreateProjectDialog } from "@/components/create-project-dialog";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { api } from "@/lib/api";
import type { Project } from "@/lib/types";

export function ProjectsList() {
  const router = useRouter();
  const [projects, setProjects] = useState<Project[]>([]);
  const [open, setOpen] = useState(false);

  async function load() {
    try {
      setProjects(await api<Project[]>("/api/projects"));
    } catch (error) {
      notify.error("Could not load projects", error instanceof Error ? error.message : undefined);
    }
  }

  useEffect(() => {
    const timer = window.setInterval(() => void load(), 4000);
    const boot = window.setTimeout(() => void load(), 0);
    return () => {
      window.clearInterval(timer);
      window.clearTimeout(boot);
    };
  }, []);

  return (
    <div className="flex flex-1 flex-col overflow-y-auto p-8">
      <div className="mb-8 flex items-end justify-between gap-4 border-b pb-5">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Projects</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Analyze conversation datasets and ask questions against extracted memory.
          </p>
        </div>
        <Hint label="Create a project from a two-person conversation export">
          <Button onClick={() => setOpen(true)}>
            <Plus />
            New project
          </Button>
        </Hint>
      </div>

      {projects.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <MessageSquareDashed />
            </EmptyMedia>
            <EmptyTitle>No projects yet</EmptyTitle>
            <EmptyDescription>
              Upload a conversation export and choose models to start extracting events, entities, and
              context.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button onClick={() => setOpen(true)}>
              <Plus />
              Create your first project
            </Button>
          </EmptyContent>
        </Empty>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {projects.map((project) => (
            <button
              key={project.id}
              className="cursor-pointer text-left"
              onClick={() => router.push(`/project/?id=${project.id}`)}
            >
              <Card className="h-full transition-colors hover:bg-muted/30">
                <CardHeader>
                  <div className="flex items-start justify-between gap-3">
                    <CardTitle className="truncate">{project.name || `Project #${project.id}`}</CardTitle>
                    <StatusBadge status={project.status} progress={project.progress} />
                  </div>
                  <CardDescription className="flex items-center gap-1.5">
                    <Cpu className="size-3.5" />
                    {project.llm_provider}:{project.llm_model}
                  </CardDescription>
                </CardHeader>
                <CardContent className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>Created {project.created_at}</span>
                  <span className="inline-flex items-center gap-1">
                    Open <ChevronRight className="size-3.5" />
                  </span>
                </CardContent>
              </Card>
            </button>
          ))}
        </div>
      )}

      <CreateProjectDialog
        open={open}
        onOpenChange={setOpen}
        onCreated={(id) => router.push(`/project/?id=${id}`)}
      />
    </div>
  );
}
