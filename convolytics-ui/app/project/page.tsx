"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { FolderKanban } from "lucide-react";

import { ProjectWorkspace } from "@/components/project-workspace";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";

function ProjectPageInner() {
  const params = useSearchParams();
  const id = Number(params.get("id"));
  if (!id) {
    return (
      <Empty className="min-h-screen border-0">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <FolderKanban />
          </EmptyMedia>
          <EmptyTitle>No project selected</EmptyTitle>
          <EmptyDescription>Select a project from the projects list.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  return <ProjectWorkspace projectId={id} />;
}

export default function ProjectPage() {
  return (
    <Suspense
      fallback={
        <Empty className="min-h-screen border-0">
          <EmptyHeader>
            <EmptyTitle>Loading project...</EmptyTitle>
          </EmptyHeader>
        </Empty>
      }
    >
      <ProjectPageInner />
    </Suspense>
  );
}
