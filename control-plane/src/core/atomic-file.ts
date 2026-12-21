import { chmod, mkdir, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import { SerialQueue } from "./async.js";
import { readIfExists } from "./fs.js";

/** A JSON state file written atomically, one queued write at a time. */
export class AtomicJsonFile {
  private readonly queue = new SerialQueue();
  private last: Promise<void> = Promise.resolve();

  constructor(private readonly path: string) {}

  /** Resolves once any in-flight write settles, whatever its outcome. */
  settled(): Promise<void> {
    return this.last.catch(() => undefined);
  }

  /** Snapshot and enqueue one JSON document. */
  write(value: unknown): Promise<void> {
    return this.writeText(`${JSON.stringify(value, null, 2)}\n`);
  }

  writeText(snapshot: string): Promise<void> {
    // SerialQueue chains off a handled promise: a write that failed (a full
    // or read-only state directory) must not reject every write after it.
    const result = this.queue.run(undefined, async () => {
      const temporary = `${this.path}.${process.pid}.tmp`;
      await writeFile(temporary, snapshot, { mode: 0o600 });
      await chmod(temporary, 0o600);
      await rename(temporary, this.path);
    });
    this.last = result;
    return result;
  }
}

/**
 * One JSON state document: loaded from disk when asked and written through an
 * {@link AtomicJsonFile}, with an absent file reading as its empty value.
 */
export class JsonStateFile<T> {
  private readonly file: AtomicJsonFile;

  constructor(
    private readonly path: string,
    private readonly parse: (value: unknown) => T,
    private readonly empty: () => T,
  ) {
    this.file = new AtomicJsonFile(path);
  }

  /** Create the state directory, then read the document. */
  async initialize(): Promise<T> {
    await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
    return this.load();
  }

  /** Wait for queued writes, then read the document from disk. */
  async refresh(): Promise<T> {
    await this.file.settled();
    return this.load();
  }

  write(value: T): Promise<void> {
    return this.file.write(value);
  }

  private async load(): Promise<T> {
    const text = await readIfExists(this.path, "utf8");
    return text === undefined ? this.empty() : this.parse(JSON.parse(text));
  }
}
