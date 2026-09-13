"use client";

import { useEffect, useState } from "react";
import { notify } from "@/lib/notify";

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { api } from "@/lib/api";
import { money, tokens } from "@/lib/format";
import type { UsageSummary } from "@/lib/types";

export function UsageDashboard() {
  const [data, setData] = useState<UsageSummary | null>(null);

  useEffect(() => {
    const boot = window.setTimeout(() => {
      api<UsageSummary>("/api/usage/summary")
        .then(setData)
        .catch((error: Error) => notify.error("Could not load usage", error.message));
    }, 0);
    return () => window.clearTimeout(boot);
  }, []);

  const overall = data?.overall;

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-6 overflow-y-auto p-8">
      <div className="border-b pb-5">
        <h1 className="text-2xl font-semibold tracking-tight">Usage</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Token spend, project cost, and operation breakdown across Convolytics.
        </p>
      </div>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
        <SummaryCard title="Total cost" value={money(overall?.total_cost || 0)} />
        <SummaryCard title="Total tokens" value={tokens(overall?.total_tokens || 0)} />
        <SummaryCard title="Projects" value={String(overall?.project_count || 0)} />
        <SummaryCard title="Operations" value={String(overall?.operation_count || 0)} />
      </div>
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        <Breakdown title="Top by project" rows={(data?.by_project || []).map((row) => [row.project_name, money(row.total_cost)])} />
        <Breakdown title="Top by model" rows={(data?.by_model || []).map((row) => [row.model_name, money(row.total_cost)])} />
      </div>
      <Breakdown title="Top by operation" rows={(data?.by_operation || []).map((row) => [row.operation, money(row.total_cost)])} />
    </div>
  );
}

function SummaryCard({ title, value }: { title: string; value: string }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-xs font-medium uppercase tracking-wider text-muted-foreground">{title}</CardTitle>
      </CardHeader>
      <CardContent>
        <p className="text-2xl font-semibold">{value}</p>
      </CardContent>
    </Card>
  );
}

function Breakdown({ title, rows }: { title: string; rows: [string, string][] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        {rows.length === 0 ? (
          <Empty className="min-h-28 border-0 p-4">
            <EmptyHeader>
              <EmptyTitle>No usage yet</EmptyTitle>
              <EmptyDescription>Spend shows up after extraction or Q&A runs.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          rows.map(([label, value]) => (
            <div key={label} className="flex items-center justify-between border-b py-2 text-sm last:border-0">
              <span>{label}</span>
              <span className="font-mono text-muted-foreground">{value}</span>
            </div>
          ))
        )}
      </CardContent>
    </Card>
  );
}
