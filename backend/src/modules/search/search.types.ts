import { z } from "zod";

export const SEARCHABLE_ENTITIES = [
  "product",
  "category",
  "user",
  "role",
  "order",
  "payment",
  "refund",
  "paymentWebhookEvent",
] as const;

export type SearchableEntity = (typeof SEARCHABLE_ENTITIES)[number];

export type SearchSyncOperation = "INSERT" | "UPDATE" | "DELETE";

export const searchSyncEventSchema = z
  .object({
    entity: z.enum(SEARCHABLE_ENTITIES),
    id: z.uuid(),
    operation: z.enum(["INSERT", "UPDATE", "DELETE"]),
  })
  .strict();

export type SearchSyncEvent = z.infer<typeof searchSyncEventSchema>;

export type SearchDocument = {
  searchText: string;
};
