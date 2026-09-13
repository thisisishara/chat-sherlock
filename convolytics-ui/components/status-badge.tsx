import { Badge } from "@/components/ui/badge";

export function StatusBadge({ status, progress }: { status: string; progress?: number }) {
  const label = status.replace(/_/g, " ");
  if (status === "completed") {
    return <Badge variant="secondary">{label}</Badge>;
  }
  if (status === "failed" || status === "cancelled") {
    return <Badge variant="destructive">{label}</Badge>;
  }
  if (typeof progress === "number" && status !== "pending") {
    return (
      <Badge variant="outline">
        {label} · {progress}%
      </Badge>
    );
  }
  return <Badge variant="outline">{label}</Badge>;
}
