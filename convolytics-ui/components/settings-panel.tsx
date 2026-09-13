"use client";

import { useEffect, useState } from "react";
import { Activity, Cpu, Plus, Trash2 } from "lucide-react";

import { FieldSelect } from "@/components/field-select";
import { Hint } from "@/components/hint";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api } from "@/lib/api";
import { isHealthy } from "@/lib/format";
import { notify } from "@/lib/notify";
import { LLM_PROVIDERS, providersFor } from "@/lib/providers";
import type { ProviderCatalog, ProviderHealth } from "@/lib/types";

export function SettingsPanel() {
  const [catalog, setCatalog] = useState<ProviderCatalog>({
    llm: {},
    embedding: {},
  });
  const [health, setHealth] = useState<ProviderHealth[]>([]);
  const [type, setType] = useState<"llm" | "embedding">("llm");
  const [provider, setProvider] = useState("openai");
  const [model, setModel] = useState("");
  const [pricingProvider, setPricingProvider] = useState("openai");
  const [pricingModel, setPricingModel] = useState("");
  const [inputPrice, setInputPrice] = useState("0");
  const [outputPrice, setOutputPrice] = useState("0");
  const [embeddingPrice, setEmbeddingPrice] = useState("0");

  const providers = providersFor(type);
  const selectedProvider = providers.includes(provider)
    ? provider
    : providers[0];

  async function load() {
    const [nextCatalog, nextHealth] = await Promise.all([
      api<ProviderCatalog>("/api/providers"),
      api<ProviderHealth[]>("/api/providers/health"),
    ]);
    setCatalog(nextCatalog);
    setHealth(nextHealth);
  }

  useEffect(() => {
    const boot = window.setTimeout(() => {
      load().catch((error: Error) =>
        notify.error("Could not load providers", error.message),
      );
    }, 0);
    return () => window.clearTimeout(boot);
  }, []);

  async function addModel() {
    if (!selectedProvider || !model.trim()) {
      notify.error(
        "Missing fields",
        "Choose a supported provider and enter a model ID.",
      );
      return;
    }
    const modelId = model.trim();
    await notify.promise(
      api("/api/providers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type,
          provider: selectedProvider,
          model: modelId,
        }),
      }).then(async () => {
        setModel("");
        await load();
      }),
      {
        loading: "Saving model...",
        success: `${selectedProvider} / ${modelId} is ready to test`,
      },
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-6 overflow-y-auto p-8">
      <div className="border-b pb-5">
        <h1 className="text-2xl font-semibold tracking-tight">
          Providers & models
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          OpenAI, Anthropic, Gemini, and OpenRouter only. Add model IDs, run
          health checks, and set pricing.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Add model</CardTitle>
          <CardDescription>
            Register a model under one of the supported providers.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <div className="grid gap-2">
              <Label>Category</Label>
              <FieldSelect
                value={type}
                onChange={(event) => {
                  const nextType = event.target.value as "llm" | "embedding";
                  const nextProviders = providersFor(nextType);
                  setType(nextType);
                  setProvider((current) =>
                    nextProviders.includes(current)
                      ? current
                      : nextProviders[0],
                  );
                }}
              >
                <option value="llm">LLM</option>
                <option value="embedding">Embedding</option>
              </FieldSelect>
            </div>
            <div className="grid gap-2">
              <Label>Provider</Label>
              <FieldSelect
                value={selectedProvider}
                onChange={(event) => setProvider(event.target.value)}
              >
                {providers.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </FieldSelect>
            </div>
            <div className="grid gap-2">
              <Label>Model ID</Label>
              <Input
                value={model}
                onChange={(event) => setModel(event.target.value)}
                placeholder="gpt-4o-mini"
              />
            </div>
          </div>
          <Button className="w-fit" onClick={() => void addModel()}>
            <Plus /> Save configuration
          </Button>
        </CardContent>
      </Card>

      {(["llm", "embedding"] as const).map((group) => {
        const models = Object.entries(catalog[group] || {}).flatMap(
          ([prov, items]) => items.map((item) => ({ prov, item })),
        );
        return (
          <Card key={group}>
            <CardHeader>
              <CardTitle className="uppercase">{group} models</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-2">
              {models.length === 0 ? (
                <Empty className="min-h-32 border-0 py-8">
                  <EmptyHeader>
                    <EmptyMedia variant="icon">
                      <Cpu />
                    </EmptyMedia>
                    <EmptyTitle>No {group} models</EmptyTitle>
                    <EmptyDescription>
                      Add a model ID above to run health checks and use it in
                      projects.
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              ) : (
                models.map(({ prov, item }) => {
                  const entry = health.find(
                    (row) =>
                      row.provider_type === group &&
                      row.provider_name === prov &&
                      row.model_name === item,
                  );
                  const healthy = isHealthy(entry?.success);
                  return (
                    <div
                      key={`${group}-${prov}-${item}`}
                      className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2"
                    >
                      <div>
                        <p className="text-sm font-medium">{item}</p>
                        <p className="text-xs text-muted-foreground">{prov}</p>
                      </div>
                      <div className="flex items-center gap-2">
                        <Badge
                          variant={
                            entry
                              ? healthy
                                ? "secondary"
                                : "destructive"
                              : "outline"
                          }
                        >
                          {entry
                            ? healthy
                              ? "Healthy"
                              : "Error"
                            : "Unverified"}
                        </Badge>
                        <Hint
                          label={`Run a live health check for ${prov}/${item}`}
                        >
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() =>
                              void notify.promise(
                                (async () => {
                                  const result = await api<{
                                    healthy: boolean;
                                    message: string;
                                  }>("/api/providers/test", {
                                    method: "POST",
                                    headers: {
                                      "Content-Type": "application/json",
                                    },
                                    body: JSON.stringify({
                                      type: group,
                                      provider: prov,
                                      model: item,
                                    }),
                                  });
                                  if (!result.healthy) {
                                    throw new Error(result.message);
                                  }
                                  await load();
                                })(),
                                {
                                  loading: `Testing ${prov}/${item}...`,
                                  success: `${prov}/${item} passed`,
                                },
                              )
                            }
                          >
                            <Activity /> Test
                          </Button>
                        </Hint>
                        <Hint label={`Remove ${item}`}>
                          <Button
                            size="icon-sm"
                            variant="destructive"
                            onClick={() =>
                              void notify.promise(
                                api(
                                  `/api/providers?type=${group}&provider=${prov}&model=${encodeURIComponent(item)}`,
                                  { method: "DELETE" },
                                ).then(() => load()),
                                {
                                  loading: `Removing ${item}...`,
                                  success: `${item} removed`,
                                },
                              )
                            }
                          >
                            <Trash2 />
                          </Button>
                        </Hint>
                      </div>
                    </div>
                  );
                })
              )}
            </CardContent>
          </Card>
        );
      })}

      <Card>
        <CardHeader>
          <CardTitle>Pricing editor</CardTitle>
          <CardDescription>Prices are stored per 1K tokens.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-5">
            <div className="grid gap-2">
              <Label>Provider</Label>
              <FieldSelect
                value={pricingProvider}
                onChange={(event) => setPricingProvider(event.target.value)}
              >
                {LLM_PROVIDERS.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </FieldSelect>
            </div>
            <div className="grid gap-2">
              <Label>Model</Label>
              <Input
                value={pricingModel}
                onChange={(event) => setPricingModel(event.target.value)}
              />
            </div>
            <div className="grid gap-2">
              <Label>Input / 1K</Label>
              <Input
                type="number"
                min="0"
                step="0.000001"
                value={inputPrice}
                onChange={(event) => setInputPrice(event.target.value)}
              />
            </div>
            <div className="grid gap-2">
              <Label>Output / 1K</Label>
              <Input
                type="number"
                min="0"
                step="0.000001"
                value={outputPrice}
                onChange={(event) => setOutputPrice(event.target.value)}
              />
            </div>
            <div className="grid gap-2">
              <Label>Embedding / 1K</Label>
              <Input
                type="number"
                min="0"
                step="0.000001"
                value={embeddingPrice}
                onChange={(event) => setEmbeddingPrice(event.target.value)}
              />
            </div>
          </div>
          <Button
            className="w-fit"
            onClick={() =>
              void notify.promise(
                api("/api/pricing", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    provider: pricingProvider,
                    model: pricingModel.trim(),
                    input_price_per_1k: Number(inputPrice || 0),
                    output_price_per_1k: Number(outputPrice || 0),
                    embedding_price_per_1k: Number(embeddingPrice || 0),
                  }),
                }),
                {
                  loading: "Saving pricing...",
                  success: `Saved ${pricingProvider}/${pricingModel.trim()}`,
                },
              )
            }
          >
            Save pricing
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
