"use client";

import { useEffect, useMemo, useState } from "react";
import { notify } from "@/lib/notify";
import { LoaderCircle, Plus, Upload } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FieldSelect } from "@/components/field-select";
import { api, apiForm } from "@/lib/api";
import { isHealthy } from "@/lib/format";
import type { Conversation, ProviderCatalog, ProviderHealth } from "@/lib/types";

export function CreateProjectDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (projectId: number) => void;
}) {
  const [catalog, setCatalog] = useState<ProviderCatalog>({ llm: {}, embedding: {} });
  const [health, setHealth] = useState<ProviderHealth[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [name, setName] = useState("");
  const [conversationId, setConversationId] = useState("");
  const [llmProvider, setLlmProvider] = useState("");
  const [llmModel, setLlmModel] = useState("");
  const [embedProvider, setEmbedProvider] = useState("");
  const [embedModel, setEmbedModel] = useState("");
  const [saving, setSaving] = useState(false);

  const llmProviders = Object.keys(catalog.llm);
  const embedProviders = Object.keys(catalog.embedding);
  const selectedLlmProvider = llmProviders.includes(llmProvider) ? llmProvider : llmProviders[0] || "";
  const selectedEmbedProvider = embedProviders.includes(embedProvider)
    ? embedProvider
    : embedProviders[0] || "";
  const llmModels = catalog.llm[selectedLlmProvider] || [];
  const embedModels = catalog.embedding[selectedEmbedProvider] || [];
  const selectedLlmModel = llmModels.includes(llmModel) ? llmModel : llmModels[0] || "";
  const selectedEmbedModel = embedModels.includes(embedModel) ? embedModel : embedModels[0] || "";

  const llmOk = isHealthy(
    health.find(
      (h) =>
        h.provider_type === "llm" &&
        h.provider_name === selectedLlmProvider &&
        h.model_name === selectedLlmModel
    )?.success
  );
  const embedOk = isHealthy(
    health.find(
      (h) =>
        h.provider_type === "embedding" &&
        h.provider_name === selectedEmbedProvider &&
        h.model_name === selectedEmbedModel
    )?.success
  );

  async function load() {
    const [providers, convos, healthRows] = await Promise.all([
      api<ProviderCatalog>("/api/providers"),
      api<Conversation[]>("/api/conversations"),
      api<ProviderHealth[]>("/api/providers/health"),
    ]);
    setCatalog(providers);
    setConversations(convos);
    setHealth(healthRows);
    const nextLlm = Object.keys(providers.llm)[0] || "";
    const nextEmbed = Object.keys(providers.embedding)[0] || "";
    setLlmProvider((current) => current || nextLlm);
    setEmbedProvider((current) => current || nextEmbed);
    setConversationId((current) => current || String(convos[0]?.id || ""));
  }

  useEffect(() => {
    if (!open) return;
    const boot = window.setTimeout(() => {
      load().catch((error: Error) => notify.error("Could not load project options", error.message));
    }, 0);
    return () => window.clearTimeout(boot);
  }, [open]);

  const ready = useMemo(
    () =>
      Boolean(
        conversationId && selectedLlmProvider && selectedLlmModel && selectedEmbedProvider && selectedEmbedModel
      ),
    [conversationId, selectedLlmProvider, selectedLlmModel, selectedEmbedProvider, selectedEmbedModel]
  );

  async function uploadFile(file: File | undefined) {
    if (!file) return;
    try {
      await notify.promise(apiForm<{ filename: string; renamed?: boolean }>("/api/upload", file), {
        loading: "Uploading conversation...",
        success: (result) =>
          result.renamed ? `Saved as ${result.filename}` : "File uploaded successfully",
      });
      await load();
    } catch {
      return;
    }
  }

  async function create() {
    setSaving(true);
    try {
      const created = await notify.promise(
        (async () => {
          for (const check of [
            ["llm", selectedLlmProvider, selectedLlmModel, "LLM"],
            ["embedding", selectedEmbedProvider, selectedEmbedModel, "Embedding"],
          ] as const) {
            const result = await api<{ healthy: boolean; message: string }>("/api/providers/test", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ type: check[0], provider: check[1], model: check[2] }),
            });
            if (!result.healthy) {
              throw new Error(`${check[3]} validation failed: ${result.message}`);
            }
          }
          return api<{ project_id: number }>("/api/projects", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              name: name.trim(),
              conversation_id: Number(conversationId),
              llm_provider: selectedLlmProvider,
              llm_model: selectedLlmModel,
              embed_provider: selectedEmbedProvider,
              embed_model: selectedEmbedModel,
            }),
          });
        })(),
        {
          loading: "Validating providers and creating project...",
          success: "Project created",
        }
      );
      onOpenChange(false);
      setName("");
      onCreated(created.project_id);
    } catch {
      return;
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>New analysis project</DialogTitle>
          <DialogDescription>
            Choose a two-person conversation and the models Convolytics should use.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <div className="rounded-xl border bg-muted/30 p-3">
            <div className="mb-2 flex items-center justify-between">
              <Label>Dataset</Label>
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-foreground hover:underline">
                <Upload className="size-3.5" />
                Upload JSON
                <input
                  type="file"
                  accept=".json"
                  className="hidden"
                  onChange={(event) => {
                    void uploadFile(event.target.files?.[0]);
                    event.target.value = "";
                  }}
                />
              </label>
            </div>
            <FieldSelect value={conversationId} onChange={(event) => setConversationId(event.target.value)}>
              {conversations.length === 0 ? (
                <option value="">No conversations uploaded yet</option>
              ) : (
                conversations.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.filename}
                  </option>
                ))
              )}
            </FieldSelect>
          </div>
          <div className="grid gap-2">
            <Label htmlFor="project-name">Project name</Label>
            <Input
              id="project-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Leave blank to auto-name"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-2">
              <Label>LLM provider</Label>
              <FieldSelect
                value={selectedLlmProvider}
                onChange={(event) => {
                  const next = event.target.value;
                  setLlmProvider(next);
                  const models = catalog.llm[next] || [];
                  setLlmModel((current) => (models.includes(current) ? current : models[0] || ""));
                }}
              >
                {llmProviders.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </FieldSelect>
            </div>
            <div className="grid gap-2">
              <Label>LLM model</Label>
              <FieldSelect value={selectedLlmModel} onChange={(event) => setLlmModel(event.target.value)}>
                {llmModels.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </FieldSelect>
            </div>
            <div className="grid gap-2">
              <Label>Embedding provider</Label>
              <FieldSelect
                value={selectedEmbedProvider}
                onChange={(event) => {
                  const next = event.target.value;
                  setEmbedProvider(next);
                  const models = catalog.embedding[next] || [];
                  setEmbedModel((current) => (models.includes(current) ? current : models[0] || ""));
                }}
              >
                {embedProviders.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </FieldSelect>
            </div>
            <div className="grid gap-2">
              <Label>Embedding model</Label>
              <FieldSelect value={selectedEmbedModel} onChange={(event) => setEmbedModel(event.target.value)}>
                {embedModels.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </FieldSelect>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3 text-xs">
            <div className={`rounded-lg border px-3 py-2 ${llmOk ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300" : "text-muted-foreground"}`}>
              LLM: {llmOk ? "healthy" : "needs a health check"}
            </div>
            <div className={`rounded-lg border px-3 py-2 ${embedOk ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300" : "text-muted-foreground"}`}>
              Embedding: {embedOk ? "healthy" : "needs a health check"}
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={!ready || saving} onClick={() => void create()}>
            {saving ? <LoaderCircle className="animate-spin" /> : <Plus />}
            Create project
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
