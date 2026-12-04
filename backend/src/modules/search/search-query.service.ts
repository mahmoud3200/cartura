import { env } from "../../config/env.js";
import { searchEngine } from "../../infrastructure/search/elasticsearch.client.js";
import type { SearchableEntity } from "./search.types.js";

type SearchEngine = Pick<typeof searchEngine, "enabled" | "searchIds">;

/**
 * Resolves a text query to entity ids. Returns null when Elasticsearch is
 * unavailable so callers can use their original Postgres text filter.
 */
export class SearchQueryService {
  constructor(private readonly engine: SearchEngine = searchEngine) {}

  async searchIds(
    entity: SearchableEntity,
    query: string,
  ): Promise<string[] | null> {
    if (!env.SEARCH_ENABLED || !this.engine.enabled) return null;

    try {
      return await this.engine.searchIds(entity, query);
    } catch (error) {
      console.warn(
        `Elasticsearch search for "${entity}" failed; using Postgres search.`,
        error,
      );
      return null;
    }
  }
}

export const searchQueryService = new SearchQueryService();
