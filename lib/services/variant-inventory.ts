import type { ClientSession } from 'mongoose';
import { ProductModel } from '@/models/Product';
import { OrderModel } from '@/models/Order';
import { PRODUCTS } from '@/lib/data/products';
import {
  cleanSku,
  getEffectiveProductStock,
  hasExplicitVariantStock,
  hasProductVariants,
  isVariantActive,
  isVariantPor,
  normalizeSkuKey,
  type NormalizedProductVariant,
  type ProductVariantHost,
  type ProductVariantInput,
} from '@/lib/variants';

export interface SkuConflict {
  sku: string;
  productId: string;
  productName: string;
  location: 'parent' | 'variant';
  variantName?: string;
}

export interface ReferencedVariantConflict {
  variantId: string;
  variantName: string;
  orderIds: string[];
}

export interface StockReservationEntry {
  productId: string;
  variantId?: string;
  quantity: number;
  hasVariant: boolean;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Checks whether any candidate SKUs (parent or variant) collide case-insensitively
 * with existing products in MongoDB or unseeded static products.
 */
export async function findGlobalSkuConflicts(params: {
  candidateSkus: Array<string | undefined | null>;
  excludeProductId?: string;
}): Promise<SkuConflict[]> {
  const cleanedCandidates = Array.from(
    new Map(
      params.candidateSkus
        .map((s) => cleanSku(s))
        .filter(Boolean)
        .map((s) => [normalizeSkuKey(s), s]),
    ).entries(),
  );

  if (cleanedCandidates.length === 0) {
    return [];
  }

  const candidateKeys = new Set(cleanedCandidates.map(([k]) => k));
  const regexes = cleanedCandidates.map(([, raw]) => new RegExp(`^${escapeRegex(raw)}$`, 'i'));

  const dbMatches = await ProductModel.find(
    {
      ...(params.excludeProductId ? { id: { $ne: params.excludeProductId } } : {}),
      $or: [{ sku: { $in: regexes } }, { 'variants.sku': { $in: regexes } }],
    },
    { id: 1, name: 1, sku: 1, variants: 1 },
  ).lean();

  const conflicts: SkuConflict[] = [];
  const seenDbIds = new Set<string>();

  for (const doc of dbMatches as Array<{
    id: string;
    name: string;
    sku?: string;
    variants?: Array<{ sku?: string; name?: string }>;
  }>) {
    seenDbIds.add(doc.id);
    if (doc.sku && candidateKeys.has(normalizeSkuKey(doc.sku))) {
      conflicts.push({
        sku: doc.sku,
        productId: doc.id,
        productName: doc.name,
        location: 'parent',
      });
    }
    if (Array.isArray(doc.variants)) {
      for (const v of doc.variants) {
        if (v.sku && candidateKeys.has(normalizeSkuKey(v.sku))) {
          conflicts.push({
            sku: v.sku,
            productId: doc.id,
            productName: doc.name,
            location: 'variant',
            variantName: v.name,
          });
        }
      }
    }
  }

  // Also inspect static catalog items that aren't overridden in DB
  for (const staticProd of PRODUCTS) {
    if (params.excludeProductId && staticProd.id === params.excludeProductId) continue;
    if (seenDbIds.has(staticProd.id)) continue;

    if (staticProd.sku && candidateKeys.has(normalizeSkuKey(staticProd.sku))) {
      conflicts.push({
        sku: staticProd.sku,
        productId: staticProd.id,
        productName: staticProd.name,
        location: 'parent',
      });
    }
    if (Array.isArray(staticProd.variants)) {
      for (const v of staticProd.variants) {
        if (v.sku && candidateKeys.has(normalizeSkuKey(v.sku))) {
          conflicts.push({
            sku: v.sku,
            productId: staticProd.id,
            productName: staticProd.name,
            location: 'variant',
            variantName: v.name,
          });
        }
      }
    }
  }

  return conflicts;
}

/**
 * Checks whether any variants removed during a catalog update (or via disabling variants)
 * are already referenced by historical orders. Blocks destructive removal so invoices and
 * order histories stay intact.
 */
export async function findRemovedReferencedVariants(params: {
  productId: string;
  previousVariants?: Array<{ id?: string; name?: string }>;
  nextHasVariants: boolean;
  nextVariants: Array<{ id: string }>;
}): Promise<ReferencedVariantConflict[]> {
  const prev = Array.isArray(params.previousVariants) ? params.previousVariants : [];
  if (prev.length === 0) return [];

  const nextIds = params.nextHasVariants ? new Set(params.nextVariants.map((v) => v.id)) : new Set<string>();
  const removed = prev.filter((v) => v.id && !nextIds.has(v.id));
  if (removed.length === 0) return [];

  const removedIds = removed.map((v) => String(v.id));
  const compositeIds = removedIds.map((vId) => `${params.productId}__${vId}`);

  const orders = (await OrderModel.find(
    {
      $or: [
        {
          items: {
            $elemMatch: {
              parentProductId: params.productId,
              variantId: { $in: removedIds },
            },
          },
        },
        {
          'items.id': { $in: compositeIds },
        },
      ],
    },
    { id: 1, items: 1 },
  )
    .limit(50)
    .lean()) as unknown as Array<{
    id: string;
    items: Array<{ id?: string; parentProductId?: string; variantId?: string }>;
  }>;

  if (!orders || orders.length === 0) return [];

  const conflictMap = new Map<string, ReferencedVariantConflict>();

  for (const order of orders) {
    for (const item of order.items || []) {
      let matchedVariantId: string | undefined;
      if (item.parentProductId === params.productId && item.variantId && removedIds.includes(item.variantId)) {
        matchedVariantId = item.variantId;
      } else if (typeof item.id === 'string') {
        const prefix = `${params.productId}__`;
        if (item.id.startsWith(prefix)) {
          const vId = item.id.slice(prefix.length);
          if (removedIds.includes(vId)) {
            matchedVariantId = vId;
          }
        }
      }

      if (matchedVariantId) {
        const meta = removed.find((r) => r.id === matchedVariantId);
        const existing = conflictMap.get(matchedVariantId) || {
          variantId: matchedVariantId,
          variantName: meta?.name || matchedVariantId,
          orderIds: [],
        };
        if (!existing.orderIds.includes(order.id)) {
          existing.orderIds.push(order.id);
        }
        conflictMap.set(matchedVariantId, existing);
      }
    }
  }

  return Array.from(conflictMap.values());
}

/**
 * Recomputes parent derived inventory & pricing summary fields from normalized variants.
 */
export function deriveParentFieldsFromVariants(params: {
  variants: NormalizedProductVariant[];
  currentAvailabilityStatus?: string;
}): {
  stockCount: number;
  inStock: boolean;
  price: number;
  priceOnRequest: boolean;
  availabilityStatus: string;
} {
  const activeVariants = params.variants.filter((v) => isVariantActive(v));
  const purchasableVariants = activeVariants.filter((v) => v.stock > 0 && v.inStock !== false);
  const stockCount = activeVariants.reduce((sum, v) => sum + Math.max(0, v.stock), 0);
  const inStock = purchasableVariants.length > 0;

  const standardPrices = activeVariants
    .filter((v) => !isVariantPor({ priceOnRequest: false }, v) && v.price > 0)
    .map((v) => v.price);

  const allActiveArePor = activeVariants.length > 0 && standardPrices.length === 0;
  const minStandardPrice = standardPrices.length > 0 ? Math.min(...standardPrices) : 0;

  let availabilityStatus = params.currentAvailabilityStatus || (inStock ? 'AVAILABLE' : 'OUT OF STOCK');
  if (
    params.currentAvailabilityStatus !== 'PRE-ORDER' &&
    params.currentAvailabilityStatus !== 'ARCHIVED' &&
    params.currentAvailabilityStatus !== 'QUARANTINED'
  ) {
    if (!inStock) {
      availabilityStatus = 'OUT OF STOCK';
    } else if (allActiveArePor) {
      availabilityStatus = 'ON REQUEST';
    } else {
      availabilityStatus = 'AVAILABLE';
    }
  }

  return {
    stockCount,
    inStock,
    price: allActiveArePor ? 0 : minStandardPrice,
    priceOnRequest: allActiveArePor,
    availabilityStatus,
  };
}

/**
 * Atomically decrements stock in MongoDB for validated order items.
 * Rolls back any already-decremented items if any subsequent item fails insufficient stock.
 */
export async function reserveOrderStock(
  requests: Array<{
    product: ProductVariantHost;
    variant?: { id: string; stock?: number; stockCount?: number; inStock?: boolean } | null;
    quantity: number;
    isDbBacked: boolean;
  }>,
  options: { session?: ClientSession } = {},
): Promise<{
  ok: true;
  reservations: StockReservationEntry[];
} | {
  ok: false;
  status: number;
  error: string;
}> {
  const { session } = options;
  const sessionOpt = session ? { session } : {};
  const applied: StockReservationEntry[] = [];

  for (const req of requests) {
    if (!req.isDbBacked) {
      // Pure static catalog record not yet materialized in MongoDB;
      // availability & inStock were already verified before reservation.
      continue;
    }

    const qty = Math.max(1, Math.floor(req.quantity));
    const productId = String(req.product.id || '');
    const isMultiVariant = hasProductVariants(req.product);

    if (isMultiVariant && req.variant?.id) {
      const explicitStock = hasExplicitVariantStock(req.variant);
      if (!explicitStock) {
        // Legacy DB variant without numeric stock field
        continue;
      }

      const updatedDoc = await ProductModel.findOneAndUpdate(
        {
          id: productId,
          isArchived: { $ne: true },
          variants: {
            $elemMatch: {
              id: req.variant.id,
              isActive: { $ne: false },
              inStock: { $ne: false },
              stock: { $gte: qty },
            },
          },
        },
        {
          $inc: {
            'variants.$.stock': -qty,
            stockCount: -qty,
          },
        },
        { new: true, ...sessionOpt },
      );

      if (!updatedDoc) {
        if (!session) {
          await restoreOrderStock(applied);
        }
        return {
          ok: false,
          status: 409,
          error: `Insufficient stock for ${req.product.name} (${req.variant.id}). Please reduce quantity or choose another variant.`,
        };
      }

      applied.push({
        productId,
        variantId: req.variant.id,
        quantity: qty,
        hasVariant: true,
      });

      // Keep variant inStock and parent aggregate inStock/availability synchronized conditionally under atomic filters
      const updatedVariant = Array.isArray(updatedDoc.variants)
        ? updatedDoc.variants.find((v: { id: string }) => v.id === req.variant!.id)
        : undefined;
      if (updatedVariant && typeof updatedVariant.stock === 'number' && updatedVariant.stock <= 0) {
        await ProductModel.findOneAndUpdate(
          {
            id: productId,
            variants: { $elemMatch: { id: req.variant.id, stock: { $lte: 0 } } },
          },
          { $set: { 'variants.$.inStock': false } },
          sessionOpt,
        );
      }

      // Clamp negative drifted parent stockCount cleanly if parent was previously out of sync
      if (typeof updatedDoc.stockCount === 'number' && updatedDoc.stockCount < 0) {
        const recomputed = getEffectiveProductStock(updatedDoc as unknown as ProductVariantHost).totalStock;
        await ProductModel.findOneAndUpdate(
          { id: productId, stockCount: { $lt: 0 } },
          { $set: { stockCount: recomputed } },
          sessionOpt,
        );
      }

      // Atomically mark parent out-of-stock ONLY when NO active variant remains in stock
      await ProductModel.findOneAndUpdate(
        {
          id: productId,
          availabilityStatus: { $nin: ['PRE-ORDER', 'QUARANTINED', 'ARCHIVED'] },
          variants: {
            $not: {
              $elemMatch: {
                isActive: { $ne: false },
                inStock: { $ne: false },
                stock: { $gt: 0 },
              },
            },
          },
        } as Record<string, unknown>,
        {
          $set: {
            inStock: false,
            availabilityStatus: 'OUT OF STOCK',
          },
        },
        sessionOpt,
      );
      continue;
    }

    // Single-variant parent product stock decrement when numeric stockCount is tracked
    if (!isMultiVariant && typeof req.product.stockCount === 'number') {
      const updatedDoc = await ProductModel.findOneAndUpdate(
        {
          id: productId,
          isArchived: { $ne: true },
          hasVariants: { $ne: true },
          inStock: { $ne: false },
          stockCount: { $gte: qty },
        },
        {
          $inc: { stockCount: -qty },
        },
        { new: true, ...sessionOpt },
      );

      if (!updatedDoc) {
        if (!session) {
          await restoreOrderStock(applied);
        }
        return {
          ok: false,
          status: 409,
          error: `Insufficient stock for ${req.product.name}. Please reduce quantity.`,
        };
      }

      applied.push({
        productId,
        quantity: qty,
        hasVariant: false,
      });

      if (typeof updatedDoc.stockCount === 'number' && updatedDoc.stockCount <= 0) {
        await ProductModel.findOneAndUpdate(
          {
            id: productId,
            stockCount: { $lte: 0 },
            availabilityStatus: { $nin: ['PRE-ORDER', 'QUARANTINED', 'ARCHIVED'] },
          } as Record<string, unknown>,
          {
            $set: {
              inStock: false,
              availabilityStatus: 'OUT OF STOCK',
            },
          },
          sessionOpt,
        );
      }
    }
  }

  return { ok: true, reservations: applied };
}

/**
 * Restores previously reserved stock counts on checkout failure or rollback.
 */
export async function restoreOrderStock(reservations: StockReservationEntry[]): Promise<void> {
  for (const entry of reservations) {
    try {
      if (entry.hasVariant && entry.variantId) {
        const updatedDoc = await ProductModel.findOneAndUpdate(
          {
            id: entry.productId,
            variants: { $elemMatch: { id: entry.variantId, isActive: { $ne: false } } },
          },
          {
            $inc: {
              'variants.$.stock': entry.quantity,
              stockCount: entry.quantity,
            },
            $set: { 'variants.$.inStock': true },
          },
          { new: true },
        );

        if (updatedDoc) {
          await ProductModel.findOneAndUpdate(
            { id: entry.productId },
            {
              $set: {
                inStock: true,
                ...(updatedDoc.availabilityStatus === 'OUT OF STOCK'
                  ? { availabilityStatus: 'AVAILABLE' }
                  : {}),
              },
            },
          );
        } else {
          // Variant was deactivated concurrently during rollback; restore variant stock only without inflating active stockCount
          await ProductModel.findOneAndUpdate(
            { id: entry.productId, 'variants.id': entry.variantId },
            { $inc: { 'variants.$.stock': entry.quantity } },
          );
        }
      } else {
        const updatedDoc = await ProductModel.findOneAndUpdate(
          { id: entry.productId },
          {
            $inc: { stockCount: entry.quantity },
            $set: { inStock: true },
          },
          { new: true },
        );

        if (updatedDoc && updatedDoc.availabilityStatus === 'OUT OF STOCK' && (updatedDoc.stockCount ?? 0) > 0) {
          await ProductModel.findOneAndUpdate(
            { id: entry.productId },
            { $set: { availabilityStatus: 'AVAILABLE' } },
          );
        }
      }
    } catch (err) {
      console.error('[variant-inventory] Failed restoring stock reservation:', entry, err);
    }
  }
}

export async function prepareCatalogVariantMutation(params: {
  mode: 'create' | 'update';
  productId?: string;
  incoming: Record<string, unknown>;
  existing?: {
    sku?: string;
    hasVariants?: boolean;
    variants?: ProductVariantInput[];
    availabilityStatus?: string;
  };
}): Promise<
  | {
      ok: true;
      patch: Record<string, unknown>;
    }
  | {
      ok: false;
      status: number;
      error: string;
    }
> {
  const { mode, productId, incoming, existing } = params;
  const variantsTouched =
    mode === 'create' || incoming.variants !== undefined || incoming.hasVariants !== undefined;

  let nextHasVariants: boolean;
  if (typeof incoming.hasVariants === 'boolean') {
    nextHasVariants = incoming.hasVariants;
  } else if (mode === 'update' && existing) {
    if (Array.isArray(incoming.variants)) {
      nextHasVariants = incoming.variants.length > 0 || Boolean(existing.hasVariants);
    } else {
      nextHasVariants =
        typeof existing.hasVariants === 'boolean'
          ? existing.hasVariants
          : Array.isArray(existing.variants) && existing.variants.length > 0;
    }
  } else {
    nextHasVariants = Array.isArray(incoming.variants) && incoming.variants.length > 0;
  }

  const parentSkuRaw =
    incoming.sku !== undefined ? cleanSku(incoming.sku as string | null | undefined) : cleanSku(existing?.sku);
  const candidateVariants = (
    incoming.variants !== undefined ? incoming.variants : existing?.variants ?? []
  ) as ProductVariantInput[];

  if (!variantsTouched && incoming.sku === undefined) {
    return { ok: true, patch: {} };
  }

  // Validate variants whenever variants/hasVariants were touched OR product is multi-variant and SKU changed
  const { validateProductVariantsPayload } = await import('@/lib/variants');
  const requireVariantSku =
    nextHasVariants && (mode === 'create' || incoming.variants !== undefined || incoming.hasVariants === true);

  const validation = validateProductVariantsPayload({
    hasVariants: nextHasVariants,
    variants: nextHasVariants ? candidateVariants : [],
    parentSku: parentSkuRaw,
    requireSku: requireVariantSku,
  });

  if (!validation.ok) {
    return { ok: false, status: 400, error: validation.error };
  }

  if (mode === 'update' && existing && productId && variantsTouched) {
    const referenced = await findRemovedReferencedVariants({
      productId,
      previousVariants: existing.variants,
      nextHasVariants,
      nextVariants: validation.variants,
    });
    if (referenced.length > 0) {
      const summary = referenced
        .map((r) => `${r.variantName} (${r.orderIds.slice(0, 3).join(', ')})`)
        .join('; ');
      return {
        ok: false,
        status: 409,
        error: `Cannot remove variant(s) referenced in existing orders: ${summary}. Mark the variant as Inactive instead to preserve order history.`,
      };
    }
  }

  const candidateSkus: string[] = [];
  if (incoming.sku !== undefined && parentSkuRaw) {
    candidateSkus.push(parentSkuRaw);
  }
  if (variantsTouched && nextHasVariants) {
    for (const v of validation.variants) {
      if (v.sku) candidateSkus.push(v.sku);
    }
  }

  if (candidateSkus.length > 0) {
    const conflicts = await findGlobalSkuConflicts({
      candidateSkus,
      excludeProductId: productId,
    });
    if (conflicts.length > 0) {
      const first = conflicts[0];
      const locLabel =
        first.location === 'variant'
          ? `variant "${first.variantName || ''}" on "${first.productName}"`
          : `product "${first.productName}"`;
      return {
        ok: false,
        status: 409,
        error: `SKU "${first.sku}" is already assigned to ${locLabel}. SKUs must be unique across the entire catalog.`,
      };
    }
  }

  const patch: Record<string, unknown> = {};
  if (incoming.sku !== undefined) {
    patch.sku = parentSkuRaw || undefined;
  }

  if (variantsTouched) {
    patch.hasVariants = validation.hasVariants;
    patch.variants = validation.hasVariants ? validation.variants : [];

    if (validation.hasVariants) {
      const derived = deriveParentFieldsFromVariants({
        variants: validation.variants,
        currentAvailabilityStatus:
          typeof incoming.availabilityStatus === 'string'
            ? incoming.availabilityStatus
            : existing?.availabilityStatus,
      });
      patch.stockCount = derived.stockCount;
      patch.inStock = derived.inStock;
      patch.price = derived.price;
      patch.priceOnRequest = derived.priceOnRequest;
      patch.availabilityStatus = derived.availabilityStatus;
    }
  }

  return { ok: true, patch };
}
