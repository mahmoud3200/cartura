import { Client } from "@elastic/elasticsearch";
import type { estypes } from "@elastic/elasticsearch";

import { env } from "../../config/env.js";
import type {
  SearchDocument,
  SearchableEntity,
} from "../../modules/search/search.types.js";

const client = env.SEARCH_ENABLED
  ? new Client({
      node: env.ELASTICSEARCH_NODE,
      requestTimeout: env.ELASTICSEARCH_REQUEST_TIMEOUT_MS,
    })
  : null;

const indexPrefix = env.ELASTICSEARCH_INDEX_PREFIX.toLowerCase().replace(
  /[^a-z0-9_-]/g,
  "_",
);

const INDEX_SETTINGS: estypes.IndicesIndexSettings = {
  // Allows the 1-24 ngram tokenizer below; ES defaults this limit to 1.
  max_ngram_diff: 23,
  analysis: {
    analyzer: {
      cartura_index: {
        type: "custom",
        tokenizer: "cartura_ngram",
        filter: ["lowercase", "asciifolding"],
      },
      cartura_search: {
        type: "custom",
        tokenizer: "standard",
        filter: ["lowercase", "asciifolding"],
      },
    },
    tokenizer: {
      cartura_ngram: {
        type: "ngram",
        min_gram: 1,
        max_gram: 24,
        token_chars: ["letter", "digit"],
      },
    },
  },
};

const INDEX_MAPPINGS: estypes.MappingTypeMapping = {
  properties: {
    searchText: {
      type: "text",
      analyzer: "cartura_index",
      search_analyzer: "cartura_search",
    },
  },
};

let indicesReady: Promise<void> | null = null;

export const searchEngine = {
  get enabled(): boolean {
    return client !== null;
  },

  indexName(entity: SearchableEntity): string {
    // Elasticsearch index names must be lowercase.
    return `${indexPrefix}_${entity.toLowerCase()}`;
  },

  async ensureIndices(): Promise<void> {
    if (!client) return;

    if (!indicesReady) {
      indicesReady = createIndices(client).catch((error: unknown) => {
        indicesReady = null;
        throw error;
      });
    }

    await indicesReady;
  },

  async searchIds(
    entity: SearchableEntity,
    query: string,
    size = 10_000,
  ): Promise<string[]> {
    if (!client) return [];
    await this.ensureIndices();

    const result = await client.search({
      index: this.indexName(entity),
      size: Math.min(10_000, Math.max(1, size)),
      _source: false,
      query: {
        match: {
          searchText: { query, operator: "and" },
        },
      },
    });

    return result.hits.hits
      .map((hit) => hit._id)
      .filter((id): id is string => typeof id === "string");
  },

  async indexDocument(
    entity: SearchableEntity,
    id: string,
    document: SearchDocument,
  ): Promise<void> {
    if (!client) return;
    await this.ensureIndices();

    await client.index({
      index: this.indexName(entity),
      id,
      document,
      refresh: "wait_for",
    });
  },

  async deleteDocument(entity: SearchableEntity, id: string): Promise<void> {
    if (!client) return;
    await this.ensureIndices();

    try {
      await client.delete({
        index: this.indexName(entity),
        id,
        refresh: "wait_for",
      });
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
  },

  async refreshIndices(): Promise<void> {
    if (!client) return;
    await this.ensureIndices();
    await client.indices.refresh({ index: `${indexPrefix}_*` });
  },
};

async function createIndices(esClient: Client): Promise<void> {
  for (const entity of [
    "product",
    "category",
    "user",
    "role",
    "order",
    "payment",
    "refund",
    "paymentWebhookEvent",
  ] as const) {
    // Elasticsearch index names must be lowercase.
    const index = `${indexPrefix}_${entity.toLowerCase()}`;
    const exists = await esClient.indices.exists({ index });
    if (exists) continue;

    await esClient.indices.create({
      index,
      settings: INDEX_SETTINGS,
      mappings: INDEX_MAPPINGS,
    });
  }
}

function isNotFound(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;

  const candidate = error as {
    status?: unknown;
    meta?: { statusCode?: unknown };
  };

  return candidate.status === 404 || candidate.meta?.statusCode === 404;
}
