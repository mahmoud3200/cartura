import type { Queue } from "bullmq";
import type { Client } from "pg";
import { Client as PgClient } from "pg";

import { env } from "../../config/env.js";
import {
  searchSyncEventSchema,
  type SearchSyncEvent,
} from "./search.types.js";

const CHANNEL = "cartura_search_changes";
const RECONNECT_DELAY_MS = 2_000;

type SearchQueue = Queue<SearchSyncEvent, unknown, "sync">;

/** Listens to Postgres NOTIFY events and enqueues one BullMQ job per change. */
export class SearchChangeListener {
  private client: Client | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  private stopped = false;

  constructor(private readonly queue: SearchQueue) {}

  async start(): Promise<void> {
    if (!env.SEARCH_SYNC_ENABLED) return;
    await this.connect();
  }

  async stop(): Promise<void> {
    this.stopped = true;

    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }

    const client = this.client;
    this.client = null;

    if (client) {
      try {
        await client.query(`UNLISTEN ${CHANNEL}`);
      } catch {
        // The connection may already be closed during shutdown.
      }
      await client.end().catch(() => undefined);
    }
  }

  private async connect(): Promise<void> {
    if (this.stopped) return;

    const client = new PgClient({ connectionString: env.DATABASE_URL });
    this.client = client;

    client.on("notification", (message) => {
      void this.handleNotification(message.payload);
    });

    client.on("error", (error) => {
      console.error("Postgres search change listener failed", error);
      this.scheduleReconnect();
    });

    client.on("end", () => {
      if (!this.stopped) this.scheduleReconnect();
    });

    try {
      await client.connect();
      await client.query(`LISTEN ${CHANNEL}`);
      console.log(`Listening for Postgres search changes on "${CHANNEL}".`);
    } catch (error) {
      console.error("Could not start Postgres search change listener", error);
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.retryTimer) return;

    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.connect();
    }, RECONNECT_DELAY_MS);
  }

  private async handleNotification(payload: string | undefined): Promise<void> {
    if (!payload) return;

    let parsed: ReturnType<typeof searchSyncEventSchema.safeParse>;
    try {
      parsed = searchSyncEventSchema.safeParse(JSON.parse(payload));
    } catch {
      console.warn("Ignoring malformed Postgres search change", payload);
      return;
    }

    if (!parsed.success) {
      console.warn("Ignoring invalid Postgres search change", payload);
      return;
    }

    try {
      await this.queue.add("sync", parsed.data, {
        // BullMQ custom job IDs cannot contain ":".
        jobId: `search_${parsed.data.entity}_${parsed.data.id}_${Date.now()}`,
        attempts: 5,
        backoff: { type: "exponential", delay: 1_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
      });
    } catch (error) {
      console.error("Could not enqueue Elasticsearch sync job", error);
    }
  }
}
