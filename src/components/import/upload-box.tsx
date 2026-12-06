"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { UploadIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { formatBytes } from "@/lib/format";

export function UploadBox() {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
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
    xhr.open("POST", `/api/imports?filename=${encodeURIComponent(f.name)}`);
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
        accept=".zip,application/zip"
        hidden
        onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])}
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
          <p className="text-sm text-muted-foreground">Upload your Snapchat “My Data” .zip. It is stored only on this machine.</p>
          <Button onClick={() => input.current?.click()}>Choose .zip file</Button>
        </div>
      )}
      {error && <p className="mt-3 text-sm text-destructive">{error}</p>}
    </div>
  );
}
