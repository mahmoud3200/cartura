import { prisma } from "../../infrastructure/database/prisma.js";
import { visibleCategoryWhere } from "../catalog/categories/categories-hierarchy.persistence.js";
import type { SearchDocument, SearchableEntity } from "./search.types.js";

/** Reads the current Postgres state used to build Elasticsearch documents. */
export class SearchDocumentsRepository {
  async findDocument(
    entity: SearchableEntity,
    id: string,
  ): Promise<SearchDocument | null> {
    switch (entity) {
      case "product":
        return this.findProductDocument(id);
      case "category":
        return this.findCategoryDocument(id);
      case "user":
        return this.findUserDocument(id);
      case "role":
        return this.findRoleDocument(id);
      case "order":
        return this.findOrderDocument(id);
      case "payment":
        return this.findPaymentDocument(id);
      case "refund":
        return this.findRefundDocument(id);
      case "paymentWebhookEvent":
        return this.findPaymentWebhookEventDocument(id);
    }
  }

  async listAllIds(entity: SearchableEntity): Promise<string[]> {
    switch (entity) {
      case "product":
        return this.ids(prisma.product.findMany({ select: { id: true } }));
      case "category":
        return this.ids(prisma.category.findMany({ select: { id: true } }));
      case "user":
        return this.ids(prisma.user.findMany({ select: { id: true } }));
      case "role":
        return this.ids(prisma.role.findMany({ select: { id: true } }));
      case "order":
        return this.ids(prisma.order.findMany({ select: { id: true } }));
      case "payment":
        return this.ids(prisma.payment.findMany({ select: { id: true } }));
      case "refund":
        return this.ids(prisma.refund.findMany({ select: { id: true } }));
      case "paymentWebhookEvent":
        return this.ids(
          prisma.paymentWebhookEvent.findMany({ select: { id: true } }),
        );
    }
  }

  private async ids(
    query: Promise<Array<{ id: string }>>,
  ): Promise<string[]> {
    return (await query).map(({ id }) => id);
  }

  private async findProductDocument(id: string): Promise<SearchDocument | null> {
    const product = await prisma.product.findFirst({
      where: { id, isDeleted: false },
      include: {
        categories: {
          where: { category: visibleCategoryWhere },
          include: { category: { select: { name: true, slug: true } } },
        },
      },
    });

    if (!product) return null;

    return toDocument([
      product.name,
      product.slug,
      product.description,
      product.sku,
      ...product.categories.flatMap(({ category }) => [
        category.name,
        category.slug,
      ]),
    ]);
  }

  private async findCategoryDocument(
    id: string,
  ): Promise<SearchDocument | null> {
    const category = await prisma.category.findFirst({
      where: { id, ...visibleCategoryWhere },
      select: { name: true, slug: true, description: true },
    });

    if (!category) return null;

    return toDocument([category.name, category.slug, category.description]);
  }

  private async findUserDocument(id: string): Promise<SearchDocument | null> {
    const user = await prisma.user.findUnique({
      where: { id },
      select: {
        name: true,
        firstName: true,
        lastName: true,
        email: true,
      },
    });

    if (!user) return null;

    return toDocument([
      user.name,
      user.firstName,
      user.lastName,
      user.email,
    ]);
  }

  private async findRoleDocument(id: string): Promise<SearchDocument | null> {
    const role = await prisma.role.findUnique({
      where: { id },
      select: {
        name: true,
        description: true,
        rolePermissions: {
          select: { permission: { select: { name: true } } },
        },
      },
    });

    if (!role) return null;

    return toDocument([
      role.name,
      role.description,
      ...role.rolePermissions.map(({ permission }) => permission.name),
    ]);
  }

  private async findOrderDocument(id: string): Promise<SearchDocument | null> {
    const order = await prisma.order.findUnique({
      where: { id },
      select: {
        orderNumber: true,
        notes: true,
        user: { select: { name: true, email: true } },
        address: {
          select: { recipientName: true, phoneNumber: true, city: true },
        },
        items: {
          select: { productName: true, productSku: true },
        },
      },
    });

    if (!order) return null;

    return toDocument([
      order.orderNumber,
      order.notes,
      order.user.name,
      order.user.email,
      order.address?.recipientName,
      order.address?.phoneNumber,
      order.address?.city,
      ...order.items.flatMap((item) => [item.productName, item.productSku]),
    ]);
  }

  private async findPaymentDocument(id: string): Promise<SearchDocument | null> {
    const payment = await prisma.payment.findUnique({
      where: { id },
      select: {
        provider: true,
        providerTransactionId: true,
        idempotencyKey: true,
        paymentMethod: true,
        status: true,
        currency: true,
        failureReason: true,
        order: {
          select: {
            orderNumber: true,
            user: { select: { name: true, email: true } },
          },
        },
      },
    });

    if (!payment) return null;

    return toDocument([
      payment.provider,
      payment.providerTransactionId,
      payment.idempotencyKey,
      payment.paymentMethod,
      payment.status,
      payment.currency,
      payment.failureReason,
      payment.order.orderNumber,
      payment.order.user.name,
      payment.order.user.email,
    ]);
  }

  private async findRefundDocument(id: string): Promise<SearchDocument | null> {
    const refund = await prisma.refund.findUnique({
      where: { id },
      select: {
        providerRefundId: true,
        status: true,
        reason: true,
        reasonCode: true,
        resolution: true,
        refundMethod: true,
        failureReason: true,
        currency: true,
        initiator: { select: { name: true, email: true } },
        reviewer: { select: { name: true, email: true } },
        payment: {
          select: {
            order: {
              select: {
                orderNumber: true,
                user: { select: { name: true, email: true } },
              },
            },
          },
        },
      },
    });

    if (!refund) return null;

    return toDocument([
      refund.providerRefundId,
      refund.status,
      refund.reason,
      refund.reasonCode,
      refund.resolution,
      refund.refundMethod,
      refund.failureReason,
      refund.currency,
      refund.initiator?.name,
      refund.initiator?.email,
      refund.reviewer?.name,
      refund.reviewer?.email,
      refund.payment.order.orderNumber,
      refund.payment.order.user.name,
      refund.payment.order.user.email,
    ]);
  }

  private async findPaymentWebhookEventDocument(
    id: string,
  ): Promise<SearchDocument | null> {
    const event = await prisma.paymentWebhookEvent.findUnique({
      where: { id },
      select: {
        provider: true,
        providerEventId: true,
        eventType: true,
        status: true,
        failureReason: true,
        paymentId: true,
      },
    });

    if (!event) return null;

    return toDocument([
      event.provider,
      event.providerEventId,
      event.eventType,
      event.status,
      event.failureReason,
      event.paymentId,
    ]);
  }
}

function toDocument(values: Array<string | null | undefined>): SearchDocument {
  return {
    searchText: values
      .filter((value): value is string => Boolean(value?.trim()))
      .join(" "),
  };
}

export const searchDocumentsRepository = new SearchDocumentsRepository();
