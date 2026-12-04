import { env } from "../../config/env.js";
import { prisma } from "../../infrastructure/database/prisma.js";
import { searchIndexerService } from "./search-indexer.service.js";

async function reindex(): Promise<void> {
  if (!env.SEARCH_ENABLED) {
    console.log("Search is disabled; nothing to reindex.");
    return;
  }

  await prisma.$connect();

  try {
    await searchIndexerService.reindexAll((entity, count) => {
      console.log(`Indexed ${count} ${entity} document(s).`);
    });
    console.log("Elasticsearch reindex complete.");
  } finally {
    await prisma.$disconnect();
  }
}

reindex().catch((error: unknown) => {
  console.error("Elasticsearch reindex failed", error);
  process.exit(1);
});
