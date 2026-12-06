import type { Readable } from "node:stream";
import yauzl from "yauzl";

export type ZipEntry = yauzl.Entry;

export class Zip {
  private constructor(
    private zip: yauzl.ZipFile,
    readonly entries: ZipEntry[],
  ) {}

  /** Opens a zip and reads its central directory (cheap, even for multi-GB files). */
  static open(path: string): Promise<Zip> {
    return new Promise((resolve, reject) => {
      yauzl.open(path, { lazyEntries: false, autoClose: false }, (err, zip) => {
        if (err || !zip) return reject(err ?? new Error("could not open zip"));
        const entries: ZipEntry[] = [];
        zip.on("entry", (e: ZipEntry) => entries.push(e));
        zip.once("end", () => resolve(new Zip(zip, entries)));
        zip.once("error", reject);
      });
    });
  }

  find(name: string): ZipEntry | undefined {
    return this.entries.find((e) => e.fileName === name);
  }

  open(entry: ZipEntry): Promise<Readable> {
    return new Promise((resolve, reject) => {
      this.zip.openReadStream(entry, (err, stream) => (err || !stream ? reject(err ?? new Error("could not read entry")) : resolve(stream)));
    });
  }

  async readText(name: string): Promise<string | null> {
    const entry = this.find(name);
    if (!entry) return null;
    const chunks: Buffer[] = [];
    for await (const c of await this.open(entry)) chunks.push(c as Buffer);
    return Buffer.concat(chunks).toString("utf8");
  }

  close() {
    this.zip.close();
  }
}
