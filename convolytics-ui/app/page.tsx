import { AppShell } from "@/components/app-shell";
import { ProjectsList } from "@/components/projects-list";

export default function HomePage() {
  return (
    <AppShell>
      <ProjectsList />
    </AppShell>
  );
}
