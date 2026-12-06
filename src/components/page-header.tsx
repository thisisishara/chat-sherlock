export function PageHeader({ title, subtitle, children }: { title: string; subtitle?: string; children?: React.ReactNode }) {
  return (
    <div className="mb-6 flex items-start justify-between gap-4">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {subtitle && <p className="text-sm text-muted-foreground">{subtitle}</p>}
      </div>
      {children}
    </div>
  );
}

export function ComingSoon({ title, step }: { title: string; step: string }) {
  return (
    <div>
      <PageHeader title={title} />
      <div className="rounded-xl border border-dashed p-10 text-center text-sm text-muted-foreground">Coming in {step}.</div>
    </div>
  );
}
