import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import { ProductModel } from '@/models/Product';
import { requirePermission } from '@/lib/rbac/guard';
import { recordAuditLog } from '@/lib/audit';
import { resolveAuthoritativeProduct } from '@/lib/services/product-resolution';
import { hasProductVariants, type ProductVariantHost } from '@/lib/variants';
import { deriveParentFieldsFromVariants } from '@/lib/services/variant-inventory';

export async function GET(req: NextRequest) {
  const { auth, errorResponse } = await requirePermission(req, 'inventory.read');
  if (errorResponse) return errorResponse;

  try {
    await connectToDatabase();
    const { searchParams } = new URL(req.url);

    const search = (searchParams.get('search') || '').trim();
    const category = searchParams.get('category') || 'all';
    const filter = searchParams.get('filter') || 'all'; // 'all', 'low_stock', 'out_of_stock', 'quarantine', 'available'
    const limit = Math.min(parseInt(searchParams.get('limit') || '50', 10), 100);
    const skip = Math.max(parseInt(searchParams.get('skip') || '0', 10), 0);

    const andConditions: Record<string, unknown>[] = [{ isArchived: { $ne: true } }];

    if (category !== 'all') {
      andConditions.push({ category });
    }

    if (filter === 'low_stock') {
      andConditions.push({
        $or: [
          { hasVariants: { $ne: true }, stockCount: { $gt: 0, $lte: 5 } },
          { hasVariants: true, variants: { $elemMatch: { isActive: { $ne: false }, stock: { $gt: 0, $lte: 5 } } } },
        ],
      });
    } else if (filter === 'out_of_stock') {
      andConditions.push({
        $or: [
          { stockCount: { $lte: 0 } },
          { inStock: false },
          { hasVariants: true, variants: { $elemMatch: { isActive: { $ne: false }, stock: { $lte: 0 } } } },
        ],
      });
    } else if (filter === 'quarantine') {
      andConditions.push({ availabilityStatus: { $in: ['QUARANTINE', 'QUARANTINED'] } });
    } else if (filter === 'available') {
      andConditions.push({ inStock: true, stockCount: { $gt: 0 } });
    }

    if (search) {
      const searchRegex = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      andConditions.push({
        $or: [
          { id: searchRegex },
          { sku: searchRegex },
          { name: searchRegex },
          { scientificName: searchRegex },
          { brand: searchRegex },
          { categoryLabel: searchRegex },
          { 'variants.sku': searchRegex },
          { 'variants.name': searchRegex },
          { 'variants.id': searchRegex },
        ],
      });
    }

    const query: Record<string, unknown> = andConditions.length === 1 ? andConditions[0] : { $and: andConditions };

    const [total, products, lowStockCount, outOfStockCount, inStockCount, quarantineCount] = await Promise.all([
      ProductModel.countDocuments(query),
      ProductModel.find(query).sort({ stockCount: 1, name: 1 }).skip(skip).limit(limit).lean(),
      ProductModel.countDocuments({
        isArchived: { $ne: true },
        $or: [
          { hasVariants: { $ne: true }, stockCount: { $gt: 0, $lte: 5 } },
          { hasVariants: true, variants: { $elemMatch: { isActive: { $ne: false }, stock: { $gt: 0, $lte: 5 } } } },
        ],
      }),
      ProductModel.countDocuments({
        isArchived: { $ne: true },
        $or: [
          { stockCount: { $lte: 0 } },
          { inStock: false },
          { hasVariants: true, variants: { $elemMatch: { isActive: { $ne: false }, stock: { $lte: 0 } } } },
        ],
      }),
      ProductModel.countDocuments({ isArchived: { $ne: true }, inStock: true, stockCount: { $gt: 0 } }),
      ProductModel.countDocuments({ isArchived: { $ne: true }, availabilityStatus: { $in: ['QUARANTINE', 'QUARANTINED'] } } as Record<string, unknown>),
    ]);

    return NextResponse.json({
      success: true,
      total,
      limit,
      skip,
      counts: {
        inStock: inStockCount,
        lowStock: lowStockCount,
        outOfStock: outOfStockCount,
        quarantine: quarantineCount,
      },
      data: products,
    });
  } catch (error: unknown) {
    return NextResponse.json({ success: false, error: error instanceof Error ? error.message : 'Server error' }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  const { auth, errorResponse } = await requirePermission(req, 'inventory.update');
  if (errorResponse) return errorResponse;

  try {
    await connectToDatabase();
    const body = await req.json();
    const {
      id,
      variantId,
      stock,
      stockCount,
      inStock,
      isActive,
      availabilityStatus,
      availabilityNote,
    } = body;

    if (!id || typeof id !== 'string') {
      return NextResponse.json({ success: false, error: 'Product ID required' }, { status: 400 });
    }

    const product = await resolveAuthoritativeProduct(id);
    if (!product) {
      return NextResponse.json({ success: false, error: 'Product not found' }, { status: 404 });
    }

    const isMultiVariant = hasProductVariants(product as unknown as ProductVariantHost);
    const incomingStock = typeof stock === 'number' ? stock : typeof stockCount === 'number' ? stockCount : undefined;

    if (isMultiVariant) {
      if (variantId && typeof variantId === 'string') {
        const variantsList = Array.isArray(product.variants) ? product.variants : [];
        const targetIndex = variantsList.findIndex((v) => v.id === variantId);
        if (targetIndex === -1) {
          return NextResponse.json(
            { success: false, error: `Variant "${variantId}" not found on product ${product.name}` },
            { status: 404 },
          );
        }

        const target = variantsList[targetIndex] as {
          id: string;
          name?: string;
          sku?: string;
          stock?: number;
          inStock?: boolean;
          isActive?: boolean;
        };
        const prevVariantStock = typeof target.stock === 'number' ? target.stock : target.inStock ? 1 : 0;

        if (incomingStock !== undefined) {
          if (!Number.isFinite(incomingStock) || incomingStock < 0 || !Number.isInteger(incomingStock)) {
            return NextResponse.json(
              { success: false, error: 'Variant stock must be a whole number >= 0' },
              { status: 400 },
            );
          }
          target.stock = incomingStock;
        }

        if (typeof isActive === 'boolean') {
          target.isActive = isActive;
        }

        const nextIsActive = target.isActive !== false;
        const nextVariantStock = typeof target.stock === 'number' ? target.stock : prevVariantStock;
        if (typeof inStock === 'boolean' && incomingStock === undefined) {
          target.inStock = nextIsActive && inStock;
        } else {
          target.inStock = nextIsActive && nextVariantStock > 0;
        }

        product.markModified('variants');
        const derived = deriveParentFieldsFromVariants({
          variants: variantsList.map((v) => ({
            id: String(v.id),
            name: String(v.name || ''),
            sku: String(v.sku || ''),
            priceType: (v as { priceType?: string }).priceType === 'por' || (v as { priceOnRequest?: boolean }).priceOnRequest ? 'por' : 'standard',
            priceOnRequest: Boolean((v as { priceType?: string }).priceType === 'por' || (v as { priceOnRequest?: boolean }).priceOnRequest),
            price: Number(v.price || 0),
            stock: typeof (v as { stock?: number }).stock === 'number' ? Math.max(0, Math.floor((v as { stock?: number }).stock!)) : v.inStock === false ? 0 : 1,
            inStock: (v as { isActive?: boolean }).isActive !== false && (typeof (v as { stock?: number }).stock === 'number' ? (v as { stock?: number }).stock! > 0 : v.inStock !== false),
            isActive: (v as { isActive?: boolean }).isActive !== false,
            image: (v as { image?: string }).image,
          })),
          currentAvailabilityStatus:
            availabilityStatus && ['AVAILABLE', 'QUARANTINE', 'RESERVED', 'SOLD', 'UNAVAILABLE', 'IN STOCK', 'OUT OF STOCK', 'ON REQUEST', 'PRE-ORDER', 'QUARANTINED'].includes(availabilityStatus)
              ? availabilityStatus
              : undefined,
        });

        product.stockCount = derived.stockCount;
        product.inStock = derived.inStock;
        product.price = derived.price;
        product.priceOnRequest = derived.priceOnRequest;
        product.availabilityStatus = derived.availabilityStatus as typeof product.availabilityStatus;

        if (availabilityNote !== undefined) {
          product.availabilityNote = typeof availabilityNote === 'string' ? availabilityNote.trim() : '';
        }

        await product.save();

        await recordAuditLog({
          action: 'PRODUCT_UPDATED',
          entityType: 'product',
          entityId: product.id,
          entityName: `${product.name} — ${target.name}`,
          summary: `Variant inventory updated for ${product.name} (${target.name} / ${target.sku || target.id}). Stock: ${nextVariantStock} (was ${prevVariantStock}), Active: ${nextIsActive}`,
          details: {
            variantId: target.id,
            variantSku: target.sku,
            prevVariantStock,
            newVariantStock: nextVariantStock,
            isActive: nextIsActive,
            aggregateStock: product.stockCount,
          },
          req,
        });

        return NextResponse.json({ success: true, data: product });
      }

      if (incomingStock !== undefined || typeof inStock === 'boolean') {
        return NextResponse.json(
          {
            success: false,
            error: 'Direct parent stock override is blocked for multi-variant products. Update individual variant stock instead.',
          },
          { status: 400 },
        );
      }

      if (availabilityStatus && ['AVAILABLE', 'QUARANTINE', 'RESERVED', 'SOLD', 'UNAVAILABLE'].includes(availabilityStatus)) {
        product.availabilityStatus = availabilityStatus;
      }
      if (availabilityNote !== undefined) {
        product.availabilityNote = typeof availabilityNote === 'string' ? availabilityNote.trim() : '';
      }
      await product.save();
      return NextResponse.json({ success: true, data: product });
    }

    const prevStock = product.stockCount;
    if (incomingStock !== undefined) {
      if (!Number.isFinite(incomingStock) || incomingStock < 0 || !Number.isInteger(incomingStock)) {
        return NextResponse.json({ success: false, error: 'Stock must be a whole number >= 0' }, { status: 400 });
      }
      product.stockCount = Math.max(0, incomingStock);
      if (incomingStock === 0) product.inStock = false;
      else if (incomingStock > 0 && product.inStock === false && inStock === undefined) {
        product.inStock = true;
      }
    }

    if (typeof inStock === 'boolean') {
      product.inStock = inStock;
    }

    if (availabilityStatus && ['AVAILABLE', 'QUARANTINE', 'RESERVED', 'SOLD', 'UNAVAILABLE'].includes(availabilityStatus)) {
      product.availabilityStatus = availabilityStatus;
    }

    if (availabilityNote !== undefined) {
      product.availabilityNote = typeof availabilityNote === 'string' ? availabilityNote.trim() : '';
    }

    await product.save();

    await recordAuditLog({
      action: 'PRODUCT_UPDATED',
      entityType: 'product',
      entityId: product.id,
      entityName: product.name,
      summary: `Inventory updated for ${product.name}. Stock: ${product.stockCount} (was ${prevStock}), InStock: ${product.inStock}`,
      details: { prevStock, newStock: product.stockCount, inStock: product.inStock, availabilityStatus: product.availabilityStatus },
      req,
    });

    return NextResponse.json({ success: true, data: product });
  } catch (error: unknown) {
    return NextResponse.json({ success: false, error: error instanceof Error ? error.message : 'Server error' }, { status: 500 });
  }
}
