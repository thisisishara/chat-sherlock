import { KeyForm } from "@/components/key-form";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { requireApprovedUser } from "@/server/auth/session";
import { chosenModels, keyStatus } from "@/server/data/api-keys";
import { getPool } from "@/server/db";
import { removeKey } from "./actions";

export const dynamic = "force-dynamic";

const LABEL = { openai: "OpenAI", anthropic: "Anthropic" } as const;

export default async function SettingsPage() {
  const user = await requireApprovedUser();
  const [keys, usage] = await Promise.all([
    keyStatus(user),
    getPool().query(
      `select kind, key_source, sum(input_tokens)::bigint i, sum(output_tokens)::bigint o, sum(cost_usd) c
       from usage_log where user_id = $1 and created_at > now() - interval '30 days' group by 1, 2 order by 1, 2`,
      [user.id],
    ),
  ]);
  const m = chosenModels();

  return (
    <div className="max-w-3xl space-y-8">
      <PageHeader title="Settings" subtitle="API keys and models used for analysis and Ask." />

      <section className="space-y-3">
        <h2 className="text-sm font-medium">API keys</h2>
        <p className="text-sm text-muted-foreground">
          Your own key is used first. Otherwise the server’s shared key is used, but only if the admin has allowed it for your account. Keys are stored encrypted and are never shown again.
        </p>
        <ul className="space-y-4">
          {keys.map((k) => (
            <li key={k.provider} className="space-y-3 rounded-xl border bg-background p-4">
              <div className="flex items-center justify-between">
                <span className="font-medium">{LABEL[k.provider]}</span>
                {k.hasOwn ? (
                  <Badge>Using your key</Badge>
                ) : k.sharedAvailable && k.sharedAllowed ? (
                  <Badge variant="secondary">Using the shared key</Badge>
                ) : k.sharedAvailable ? (
                  <Badge variant="outline">Shared key not enabled for you</Badge>
                ) : (
                  <Badge variant="outline">No key</Badge>
                )}
              </div>
              <KeyForm provider={k.provider} hasOwn={k.hasOwn} />
              {k.hasOwn && (
                <form action={removeKey}>
                  <input type="hidden" name="provider" value={k.provider} />
                  <Button type="submit" size="sm" variant="ghost">Remove my key</Button>
                </form>
              )}
            </li>
          ))}
        </ul>
      </section>

      <section className="space-y-2">
        <h2 className="text-sm font-medium">Models</h2>
        <p className="text-sm text-muted-foreground">
          Embeddings: <span className="font-mono">{m.embedModel}</span> (OpenAI). Analysis model:{" "}
          {m.llmModel ? <span className="font-mono">{m.llmProvider} / {m.llmModel}</span> : <span className="text-destructive">not set. Add DEFAULT_LLM_MODEL to .env and restart.</span>} These come from <span className="font-mono">.env</span>.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-sm font-medium">Usage, last 30 days</h2>
        {usage.rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing yet.</p>
        ) : (
          <table className="w-full text-sm">
            <thead className="text-left text-muted-foreground">
              <tr><th className="py-1 font-normal">Kind</th><th className="font-normal">Key</th><th className="text-right font-normal">Input tokens</th><th className="text-right font-normal">Output tokens</th><th className="text-right font-normal">Cost</th></tr>
            </thead>
            <tbody>
              {usage.rows.map((r) => (
                <tr key={`${r.kind}-${r.key_source}`} className="border-t">
                  <td className="py-1">{r.kind}</td>
                  <td>{r.key_source}</td>
                  <td className="text-right tabular-nums">{Number(r.i).toLocaleString()}</td>
                  <td className="text-right tabular-nums">{Number(r.o).toLocaleString()}</td>
                  <td className="text-right tabular-nums">{r.c == null ? "—" : `$${Number(r.c).toFixed(4)}`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="text-xs text-muted-foreground">Cost shows “—” unless LLM_PRICE_IN_PER_M / LLM_PRICE_OUT_PER_M / EMBED_PRICE_PER_M are set in .env.</p>
      </section>
    </div>
  );
}
