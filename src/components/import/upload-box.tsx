"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { UploadIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { formatBytes } from "@/lib/format";
import { PLATFORM_IDS, PLATFORMS, type Platform } from "@/lib/platforms";
import { cn } from "@/lib/utils";

export function UploadBox() {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [platform, setPlatform] = useState<Platform>("snapchat");
  const [file, setFile] = useState<File | null>(null);
  const [pct, setPct] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function upload(f: File) {
    setFile(f);
    setBusy(true);
    setError(null);
    setPct(0);
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `/api/imports?filename=${encodeURIComponent(f.name)}&platform=${platform}`);
    xhr.upload.onprogress = (e) => e.lengthComputable && setPct(Math.round((e.loaded / e.total) * 100));
    xhr.onload = () => {
      let body: { id?: string; error?: string } = {};
      try {
        body = JSON.parse(xhr.responseText);
      } catch {}
      if (xhr.status === 200 && body.id) router.push(`/import/${body.id}`);
      else {
        setError(body.error ?? `Upload failed (${xhr.status})`);
        setBusy(false);
      }
    };
    xhr.onerror = () => {
      setError("Network error during upload");
      setBusy(false);
    };
    xhr.send(f);
  }

  return (
    <div className="rounded-xl border border-dashed p-8 text-center">
      <input
        ref={input}
        type="file"
        accept={PLATFORMS[platform].accept}
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) upload(f);
        }}
      />
      {busy && file ? (
        <div className="mx-auto max-w-md space-y-2 text-left">
          <p className="text-sm">
            Uploading <span className="font-medium">{file.name}</span> ({formatBytes(file.size)}) — {pct}%
          </p>
          <Progress value={pct} />
        </div>
      ) : (
        <div className="space-y-3">
          <UploadIcon className="mx-auto size-6 text-muted-foreground" />
          <div role="radiogroup" aria-label="Import from" className="inline-flex rounded-lg border bg-background p-0.5">
            {PLATFORM_IDS.map((p) => (
              <button
                key={p}
                type="button"
                role="radio"
                aria-checked={platform === p}
                onClick={() => {
                  setPlatform(p);
                  setError(null);
                }}
                className={cn("rounded-md px-3 py-1 text-sm", platform === p ? "bg-muted font-medium" : "text-muted-foreground hover:text-foreground")}
              >
                {PLATFORMS[p].label}
              </button>
            ))}
          </div>
          <p className="text-sm text-muted-foreground">
            {PLATFORMS[platform].hint} It is stored only on this machine.{" "}
            <a href={platform === "generic" ? "/docs/generic-format" : "/docs/import"} target="_blank" rel="noopener" className="underline underline-offset-2">
              How to get this file
            </a>
          </p>
          <Button onClick={() => input.current?.click()}>Choose {PLATFORMS[platform].extension} file</Button>
        </div>
      )}
      {error && <p className="mt-3 text-sm text-destructive">{error}</p>}
    </div>
  );
}
