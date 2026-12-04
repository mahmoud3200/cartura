import { searchEngine } from "../../infrastructure/search/elasticsearch.client.js";
import {
  searchDocumentsRepository,
  type SearchDocumentsRepository,
} from "./search-documents.repository.js";
import { SEARCHABLE_ENTITIES, type SearchableEntity } from "./search.types.js";

type SearchEngine = Pick<
  typeof searchEngine,
  "ensureIndices" | "indexDocument" | "deleteDocument"
>;

/** Applies Postgres state to Elasticsearch for one entity or a full backfill. */
export class SearchIndexerService {
  constructor(
    private readonly repository: SearchDocumentsRepository = searchDocumentsRepository,
    private readonly engine: SearchEngine = searchEngine,
  ) {}

  async syncEntity(
    entity: SearchableEntity,
    id: string,
  ): Promise<"indexed" | "deleted"> {
    const document = await this.repository.findDocument(entity, id);

    if (!document) {
      await this.engine.deleteDocument(entity, id);
      return "deleted";
    }

    await this.engine.indexDocument(entity, id, document);
    return "indexed";
  }

  async reindexAll(
    onEntityComplete?: (entity: SearchableEntity, count: number) => void,
  ): Promise<void> {
    await this.engine.ensureIndices();

    for (const entity of SEARCHABLE_ENTITIES) {
      const ids = await this.repository.listAllIds(entity);

      for (const id of ids) {
        await this.syncEntity(entity, id);
      }

      onEntityComplete?.(entity, ids.length);
    }
  }
}

export const searchIndexerService = new SearchIndexerService();
