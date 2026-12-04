import type { ListPaymentWebhookEventsQuery } from "@cartura/contracts/payments";

import type { Prisma } from "../../generated/prisma/client.js";
import { prisma } from "../../infrastructure/database/prisma.js";
import { createPaginatedResult } from "../../shared/pagination/pagination.js";
import {
  paymentInclude,
  type PaymentWithOrder,
} from "./payments.persistence.js";

export class PaymentsQueriesRepository {
  getForUser(userId: string, paymentId: string) {
    return prisma.payment.findFirst({
      where: {
        id: paymentId,
        order: { userId },
      },
      include: paymentInclude,
    });
  }

  async list(
    query: {
      q?: string;
      status?: string;
      provider?: string;
      orderId?: string;
      page: number;
      limit: number;
    },
    searchIds: string[] | null = null,
  ) {
    const where: Prisma.PaymentWhereInput = {};

    if (query.status) where.status = query.status;
    if (query.provider) where.provider = query.provider;
    if (query.orderId) where.orderId = query.orderId;
    if (searchIds !== null) {
      where.id = { in: searchIds };
    } else if (query.q) {
      where.OR = [
        { providerTransactionId: { contains: query.q, mode: "insensitive" } },
        { idempotencyKey: { contains: query.q, mode: "insensitive" } },
        { paymentMethod: { contains: query.q, mode: "insensitive" } },
        { status: { contains: query.q, mode: "insensitive" } },
        { currency: { contains: query.q, mode: "insensitive" } },
        { failureReason: { contains: query.q, mode: "insensitive" } },
        { order: { orderNumber: { contains: query.q, mode: "insensitive" } } },
        { order: { user: { name: { contains: query.q, mode: "insensitive" } } } },
        { order: { user: { email: { contains: query.q, mode: "insensitive" } } } },
      ];
    }

    const [items, totalItems] = await Promise.all([
      prisma.payment.findMany({
        where,
        include: paymentInclude,
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      }),
      prisma.payment.count({ where }),
    ]);

    return createPaginatedResult(items, totalItems, query);
  }

  async listWebhookEvents(
    query: ListPaymentWebhookEventsQuery,
    searchIds: string[] | null = null,
  ) {
    const where: Prisma.PaymentWebhookEventWhereInput = {};

    if (query.status) where.status = query.status;
    if (query.provider) where.provider = query.provider;
    if (query.paymentId) where.paymentId = query.paymentId;
    if (searchIds !== null) {
      where.id = { in: searchIds };
    } else if (query.q) {
      where.OR = [
        { provider: { contains: query.q, mode: "insensitive" } },
        { providerEventId: { contains: query.q, mode: "insensitive" } },
        { eventType: { contains: query.q, mode: "insensitive" } },
        { status: { contains: query.q, mode: "insensitive" } },
        { failureReason: { contains: query.q, mode: "insensitive" } },
        { paymentId: query.q.match(/^[0-9a-f-]{36}$/i) ? query.q : undefined },
      ].filter((entry) => Object.values(entry)[0] !== undefined) as Prisma.PaymentWebhookEventWhereInput[];
    }
    const [items, totalItems] = await Promise.all([
      prisma.paymentWebhookEvent.findMany({
        where,
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        orderBy: [{ receivedAt: "desc" }, { id: "desc" }],
      }),
      prisma.paymentWebhookEvent.count({ where }),
    ]);

    return createPaginatedResult(items, totalItems, query);
  }

  getWebhookEvent(eventId: string) {
    return prisma.paymentWebhookEvent.findUnique({
      where: { id: eventId },
    });
  }

  findPaymobPayment(
    paymobOrderId: number | null,
    merchantOrderId: string,
  ): Promise<PaymentWithOrder | null> {
    if (paymobOrderId === null && !merchantOrderId) {
      return Promise.resolve(null);
    }

    return prisma.payment.findFirst({
      where: {
        provider: "paymob",
        ...(paymobOrderId === null
          ? {}
          : {
              metadata: {
                path: ["paymobOrderId"],
                equals: paymobOrderId,
              },
            }),
        ...(merchantOrderId
          ? { order: { orderNumber: merchantOrderId } }
          : {}),
      },
      include: paymentInclude,
    });
  }
}

export const paymentsQueriesRepository = new PaymentsQueriesRepository();
