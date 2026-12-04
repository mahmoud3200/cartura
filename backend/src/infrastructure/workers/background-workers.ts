import { Queue, Worker, type Job } from "bullmq";
import { Redis } from "ioredis";

import { env } from "../../config/env.js";
import { mediaService } from "../../modules/media/media.service.js";
import { notificationDeliveryService } from "../../modules/notifications/index.js";
import { ordersService } from "../../modules/orders/index.js";
import { outboxService } from "../../modules/outbox/index.js";
import {
  SearchChangeListener,
  searchIndexerService,
  type SearchSyncEvent,
} from "../../modules/search/index.js";
import { searchEngine } from "../search/elasticsearch.client.js";

type WorkerHandle = {
  stop: () => Promise<void>;
};

const MAINTENANCE_QUEUE = "maintenance";
const SEARCH_QUEUE = "search-index";

const workerTasks = {
  outbox: () => outboxService.processBatch(),
  notificationDeliveries: () =>
    notificationDeliveryService.processPending(),
  staleOrders: () => ordersService.cancelExpiredAwaitingPaymentOrders(),
  expiredMedia: () =>
    mediaService.cleanupExpiredPending(env.MEDIA_CLEANUP_BATCH_SIZE),
} satisfies Record<string, () => Promise<unknown>>;

type WorkerTaskName = keyof typeof workerTasks;

type SearchResources = {
  queue?: Queue<SearchSyncEvent, unknown, "sync">;
  worker?: Worker<SearchSyncEvent, unknown, "sync">;
  listener?: SearchChangeListener;
  queueConnection?: Redis;
  workerConnection?: Redis;
};

export async function startBackgroundWorkers(): Promise<WorkerHandle> {
  if (!env.BACKGROUND_WORKERS_ENABLED || !env.REDIS_URL) {
    if (env.BACKGROUND_WORKERS_ENABLED && !env.REDIS_URL) {
      console.warn(
        "Background workers are enabled but REDIS_URL is empty; workers were not started.",
      );
    }

    return { stop: async () => undefined };
  }

  await ensureSearchIndices();

  const queueConnection = new Redis(env.REDIS_URL, {
    maxRetriesPerRequest: 1,
  });
  queueConnection.on("error", (error) => {
    console.error("BullMQ queue Redis connection failed", error.message);
  });

  const queue = new Queue<undefined, unknown, WorkerTaskName>(
    MAINTENANCE_QUEUE,
    {
      connection: queueConnection,
      prefix: env.BULLMQ_PREFIX,
      defaultJobOptions: {
        attempts: 5,
        backoff: { type: "exponential", delay: 1000 },
        removeOnComplete: 100,
        removeOnFail: 500,
      },
    },
  );

  let maintenanceWorker: Worker<undefined, unknown, WorkerTaskName> | undefined;

  try {
    await withTimeout(
      Promise.all([
        queue.upsertJobScheduler(
          "outbox",
          { every: env.OUTBOX_POLL_INTERVAL_MS },
          { name: "outbox" },
        ),
        queue.upsertJobScheduler(
          "notificationDeliveries",
          { every: env.NOTIFICATION_DELIVERY_POLL_INTERVAL_MS },
          { name: "notificationDeliveries" },
        ),
        queue.upsertJobScheduler(
          "staleOrders",
          { every: env.STALE_ORDER_POLL_INTERVAL_MS },
          { name: "staleOrders" },
        ),
        queue.upsertJobScheduler(
          "expiredMedia",
          { every: env.MEDIA_CLEANUP_POLL_INTERVAL_MS },
          { name: "expiredMedia" },
        ),
      ]),
      10_000,
    );
  } catch (error) {
    await Promise.allSettled([queue.close()]);
    queueConnection.disconnect();
    throw new Error(
      'BullMQ could not initialize. Run "pnpm redis:up" and verify that Redis is healthy.',
      { cause: error },
    );
  }

  const workerConnection = new Redis(env.REDIS_URL, {
    maxRetriesPerRequest: null,
  });
  workerConnection.on("error", (error) => {
    console.error("BullMQ worker Redis connection failed", error.message);
  });

  try {
    maintenanceWorker = new Worker<undefined, unknown, WorkerTaskName>(
      MAINTENANCE_QUEUE,
      async (job: Job<undefined, unknown, WorkerTaskName>) => {
        const task = workerTasks[job.name];

        if (!task) {
          throw new Error(`Unknown maintenance job "${job.name}"`);
        }

        return task();
      },
      {
        connection: workerConnection,
        prefix: env.BULLMQ_PREFIX,
        concurrency: 3,
      },
    );
    await withTimeout(maintenanceWorker.waitUntilReady(), 10_000);
  } catch (error) {
    await Promise.allSettled([maintenanceWorker?.close(true), queue.close()]);
    queueConnection.disconnect();
    workerConnection.disconnect();
    throw new Error("BullMQ worker could not initialize.", { cause: error });
  }

  maintenanceWorker.on("failed", (job, error) => {
    console.error(
      `Background job "${job?.name ?? "unknown"}" failed`,
      error,
    );
  });

  let searchResources: SearchResources = {};
  if (env.SEARCH_SYNC_ENABLED) {
    searchResources = await startSearchWorkers();
  }

  return {
    stop: async () => {
      await stopSearchWorkers(searchResources);
      await maintenanceWorker!.close();
      await queue.close();
      await Promise.all([queueConnection.quit(), workerConnection.quit()]);
    },
  };
}

async function startSearchWorkers(): Promise<SearchResources> {
  const resources: SearchResources = {};

  try {
    resources.queueConnection = new Redis(env.REDIS_URL, {
      maxRetriesPerRequest: 1,
    });
    resources.queueConnection.on("error", (error) => {
      console.error("Search queue Redis connection failed", error.message);
    });

    resources.queue = new Queue<SearchSyncEvent, unknown, "sync">(
      SEARCH_QUEUE,
      {
        connection: resources.queueConnection,
        prefix: env.BULLMQ_PREFIX,
        defaultJobOptions: {
          attempts: 5,
          backoff: { type: "exponential", delay: 1_000 },
          removeOnComplete: 100,
          removeOnFail: 500,
        },
      },
    );

    resources.workerConnection = new Redis(env.REDIS_URL, {
      maxRetriesPerRequest: null,
    });
    resources.workerConnection.on("error", (error) => {
      console.error("Search worker Redis connection failed", error.message);
    });

    resources.worker = new Worker<SearchSyncEvent, unknown, "sync">(
      SEARCH_QUEUE,
      async (job: Job<SearchSyncEvent, unknown, "sync">) =>
        searchIndexerService.syncEntity(job.data.entity, job.data.id),
      {
        connection: resources.workerConnection,
        prefix: env.BULLMQ_PREFIX,
        concurrency: env.SEARCH_INDEX_CONCURRENCY,
      },
    );

    await withTimeout(resources.worker.waitUntilReady(), 10_000);

    resources.worker.on("failed", (job, error) => {
      console.error(
        `Search index job "${job?.name ?? "unknown"}" failed`,
        error,
      );
    });

    resources.listener = new SearchChangeListener(resources.queue);
    await resources.listener.start();

    console.log("Elasticsearch sync workers ready.");
    return resources;
  } catch (error) {
    await stopSearchWorkers(resources);
    throw new Error("Elasticsearch sync workers could not initialize.", {
      cause: error,
    });
  }
}

async function stopSearchWorkers(resources: SearchResources): Promise<void> {
  await Promise.allSettled([
    resources.listener?.stop(),
    resources.worker?.close(true),
    resources.queue?.close(),
  ]);

  await Promise.allSettled([
    resources.queueConnection?.quit(),
    resources.workerConnection?.quit(),
  ]);
}

async function ensureSearchIndices(): Promise<void> {
  if (!env.SEARCH_ENABLED) return;

  try {
    await withTimeout(searchEngine.ensureIndices(), 10_000);
  } catch (error) {
    console.warn(
      "Elasticsearch is unavailable; search will fall back to Postgres until it recovers.",
      error,
    );
  }
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      reject(new Error(`Redis initialization timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    promise.then(
      (value) => {
        clearTimeout(timeout);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timeout);
        reject(error);
      },
    );
  });
}
