import type { ProductWarranty } from '@/lib/data/products';

export type VariantPriceType = 'standard' | 'por';

export interface ProductVariantInput {
  id?: string;
  name?: string;
  sku?: string;
  price?: number | string;
  priceType?: VariantPriceType | string;
  priceOnRequest?: boolean;
  stock?: number | string;
  stockCount?: number | string;
  inStock?: boolean;
  isActive?: boolean;
  image?: string | null;
  specs?: Record<string, string>;
  warranty?: ProductWarranty;
}

export interface ProductVariantHost {
  id?: string;
  name?: string;
  sku?: string;
  price?: number;
  priceOnRequest?: boolean;
  inStock?: boolean;
  stockCount?: number;
  availabilityStatus?: string;
  isArchived?: boolean;
  hasVariants?: boolean;
  images?: string[];
  variants?: ProductVariantInput[];
}

export interface NormalizedProductVariant {
  id: string;
  name: string;
  sku: string;
  priceType: VariantPriceType;
  priceOnRequest: boolean;
  price: number;
  stock: number;
  inStock: boolean;
  isActive: boolean;
  image?: string;
  specs?: Record<string, string>;
  warranty?: ProductWarranty;
}

export interface VariantStockInfo {
  tracked: boolean;
  stock: number;
  inStock: boolean;
}

export interface MarketplacePriceSummary {
  kind: 'single' | 'fixed' | 'range' | 'starting_por' | 'por' | 'unavailable';
  label: string;
  minPrice: number;
  maxPrice: number;
  sortPrice: number;
  activeVariantCount: number;
  purchasableVariantCount: number;
  hasAnyPor: boolean;
}

export interface VariantValidationSuccess {
  ok: true;
  hasVariants: boolean;
  variants: NormalizedProductVariant[];
  aggregateStock: number;
  anyPurchasable: boolean;
}

export interface VariantValidationFailure {
  ok: false;
  error: string;
  fieldErrors?: Record<string, string>;
}

export type VariantValidationResult = VariantValidationSuccess | VariantValidationFailure;

export function formatINR(amount: number): string {
  const safe = Number.isFinite(amount) ? Math.round(amount) : 0;
  return `₹${safe.toLocaleString('en-IN')}`;
}

export function sanitizeVariantId(raw: string, fallback = 'variant'): string {
  const cleaned = String(raw || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || fallback;
}

export function normalizeSkuKey(sku: string | undefined | null): string {
  return String(sku ?? '').trim().toUpperCase();
}

export function cleanSku(sku: string | undefined | null): string {
  return String(sku ?? '').trim();
}

export function parseCompositeCartItemId(rawId: string | undefined | null): {
  parentId: string;
  variantId?: string;
} {
  const id = String(rawId ?? '').trim();
  const sepIndex = id.indexOf('__');
  if (sepIndex === -1) {
    return { parentId: id };
  }
  const parentId = id.slice(0, sepIndex).trim();
  const variantId = id.slice(sepIndex + 2).trim();
  return variantId ? { parentId, variantId } : { parentId };
}

export function buildCompositeCartItemId(parentId: string, variantId?: string | null): string {
  const cleanParent = String(parentId || '').trim();
  const cleanVariant = String(variantId || '').trim();
  return cleanVariant ? `${cleanParent}__${cleanVariant}` : cleanParent;
}

/**
 * Determines whether a product operates as a multi-variant parent.
 * Maintains backward compatibility for legacy products that define variants[]
 * without an explicit hasVariants boolean flag.
 */
export function hasProductVariants(product: ProductVariantHost | null | undefined): boolean {
  if (!product) return false;
  if (typeof product.hasVariants === 'boolean') {
    return product.hasVariants;
  }
  return Array.isArray(product.variants) && product.variants.length > 0;
}

export function isVariantActive(variant: ProductVariantInput | null | undefined): boolean {
  return variant?.isActive !== false;
}

export function getVariantPriceType(
  product: ProductVariantHost | null | undefined,
  variant: ProductVariantInput | null | undefined,
): VariantPriceType {
  if (!variant) {
    return product?.priceOnRequest ? 'por' : 'standard';
  }
  if (variant.priceType === 'por' || variant.priceOnRequest === true) {
    return 'por';
  }
  if (variant.priceType === 'standard') {
    return 'standard';
  }
  if (typeof variant.price === 'number' && Number.isFinite(variant.price) && variant.price > 0) {
    return 'standard';
  }
  if (typeof variant.price === 'string' && variant.price.trim() !== '') {
    const parsed = Number(variant.price);
    if (Number.isFinite(parsed) && parsed > 0) {
      return 'standard';
    }
  }
  return product?.priceOnRequest ? 'por' : 'standard';
}

export function isVariantPor(
  product: ProductVariantHost | null | undefined,
  variant: ProductVariantInput | null | undefined,
): boolean {
  return getVariantPriceType(product, variant) === 'por';
}

export function getVariantPrice(
  product: ProductVariantHost | null | undefined,
  variant: ProductVariantInput | null | undefined,
): number {
  if (isVariantPor(product, variant)) {
    return 0;
  }
  const rawPrice = variant?.price;
  if (typeof rawPrice === 'number' && Number.isFinite(rawPrice) && rawPrice >= 0) {
    return rawPrice;
  }
  if (typeof rawPrice === 'string' && rawPrice.trim() !== '') {
    const parsed = Number(rawPrice);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return parsed;
    }
  }
  const fallback = Number(product?.price ?? 0);
  return Number.isFinite(fallback) && fallback >= 0 ? fallback : 0;
}

export function hasExplicitVariantStock(variant: ProductVariantInput | null | undefined): boolean {
  if (!variant) return false;
  return (
    (typeof variant.stock === 'number' && Number.isFinite(variant.stock)) ||
    (typeof variant.stockCount === 'number' && Number.isFinite(variant.stockCount))
  );
}

export function getVariantStockInfo(
  product: ProductVariantHost | null | undefined,
  variant: ProductVariantInput | null | undefined,
): VariantStockInfo {
  if (!variant) {
    const hasParentStock = typeof product?.stockCount === 'number' && Number.isFinite(product.stockCount);
    const parentStock = hasParentStock ? Math.max(0, Math.floor(product!.stockCount!)) : 0;
    const isParentAvailable =
      !product?.isArchived &&
      product?.inStock !== false &&
      product?.availabilityStatus !== 'OUT OF STOCK' &&
      (!hasParentStock || parentStock > 0);
    return {
      tracked: hasParentStock,
      stock: hasParentStock ? parentStock : isParentAvailable ? 99 : 0,
      inStock: isParentAvailable,
    };
  }

  if (typeof variant.stock === 'number' && Number.isFinite(variant.stock)) {
    const stock = Math.max(0, Math.floor(variant.stock));
    return {
      tracked: true,
      stock,
      inStock: isVariantActive(variant) && variant.inStock !== false && stock > 0,
    };
  }

  if (typeof variant.stockCount === 'number' && Number.isFinite(variant.stockCount)) {
    const stock = Math.max(0, Math.floor(variant.stockCount));
    return {
      tracked: true,
      stock,
      inStock: isVariantActive(variant) && variant.inStock !== false && stock > 0,
    };
  }

  // Legacy variant without numeric variant.stock (e.g. static catalogue records)
  const hasParentStock = typeof product?.stockCount === 'number' && Number.isFinite(product.stockCount);
  const parentStock = hasParentStock ? Math.max(0, Math.floor(product!.stockCount!)) : undefined;
  const available =
    isVariantActive(variant) &&
    variant.inStock !== false &&
    !product?.isArchived &&
    product?.availabilityStatus !== 'OUT OF STOCK' &&
    product?.inStock !== false &&
    (parentStock === undefined || parentStock > 0);

  return {
    tracked: hasParentStock,
    stock: available ? (parentStock !== undefined ? parentStock : 99) : 0,
    inStock: available,
  };
}

export function isVariantPurchasable(
  product: ProductVariantHost | null | undefined,
  variant: ProductVariantInput | null | undefined,
): boolean {
  if (!product || product.isArchived || product.availabilityStatus === 'ARCHIVED') {
    return false;
  }
  if (!variant) {
    return getVariantStockInfo(product, undefined).inStock;
  }
  if (!isVariantActive(variant) || variant.inStock === false) {
    return false;
  }
  const stockInfo = getVariantStockInfo(product, variant);
  return stockInfo.inStock && stockInfo.stock > 0;
}

export function getActiveVariants<T extends ProductVariantInput>(
  product: (Omit<ProductVariantHost, 'variants'> & { variants?: T[] }) | null | undefined,
): T[] {
  if (!product || !Array.isArray(product.variants)) return [];
  return product.variants.filter((v) => isVariantActive(v));
}

export function getPurchasableVariants<T extends ProductVariantInput>(
  product: (Omit<ProductVariantHost, 'variants'> & { variants?: T[] }) | null | undefined,
): T[] {
  return getActiveVariants<T>(product).filter((v) => isVariantPurchasable(product, v));
}

export function getEffectiveProductStock(product: ProductVariantHost | null | undefined): {
  tracked: boolean;
  totalStock: number;
  lowStock: boolean;
  outOfStock: boolean;
} {
  if (!product) {
    return { tracked: true, totalStock: 0, lowStock: false, outOfStock: true };
  }

  if (hasProductVariants(product) && Array.isArray(product.variants)) {
    const active = getActiveVariants(product);
    if (active.length === 0) {
      return { tracked: true, totalStock: 0, lowStock: false, outOfStock: true };
    }
    const anyExplicit = active.some((v) => hasExplicitVariantStock(v));
    if (anyExplicit) {
      const total = active.reduce((sum, v) => {
        const info = getVariantStockInfo(product, v);
        return sum + (v.inStock === false ? 0 : info.stock);
      }, 0);
      const anyPurchasable = active.some((v) => isVariantPurchasable(product, v));
      return {
        tracked: true,
        totalStock: total,
        lowStock: anyPurchasable && total > 0 && total <= 5,
        outOfStock: !anyPurchasable || total <= 0,
      };
    }

    // Legacy variant product without explicit per-variant stock numbers
    const anyPurchasable = active.some((v) => isVariantPurchasable(product, v));
    const fallbackParent =
      typeof product.stockCount === 'number' && Number.isFinite(product.stockCount)
        ? Math.max(0, Math.floor(product.stockCount))
        : anyPurchasable
          ? 99
          : 0;
    return {
      tracked: typeof product.stockCount === 'number',
      totalStock: anyPurchasable ? fallbackParent : 0,
      lowStock: anyPurchasable && typeof product.stockCount === 'number' && fallbackParent > 0 && fallbackParent <= 5,
      outOfStock: !anyPurchasable,
    };
  }

  const info = getVariantStockInfo(product, undefined);
  return {
    tracked: info.tracked,
    totalStock: info.stock,
    lowStock: info.tracked && info.inStock && info.stock > 0 && info.stock <= 5,
    outOfStock: !info.inStock || (info.tracked && info.stock <= 0),
  };
}

export function isProductAvailable(product: ProductVariantHost | null | undefined): boolean {
  if (!product || product.isArchived || product.availabilityStatus === 'OUT OF STOCK') {
    return false;
  }
  if (hasProductVariants(product)) {
    return getPurchasableVariants(product).length > 0;
  }
  return getVariantStockInfo(product, undefined).inStock;
}

export function resolveVariantImage(
  product: ProductVariantHost | null | undefined,
  variant: ProductVariantInput | null | undefined,
): string | undefined {
  const variantImg = typeof variant?.image === 'string' ? variant.image.trim() : '';
  if (variantImg) return variantImg;
  const firstParent = Array.isArray(product?.images) ? product?.images[0]?.trim() : '';
  return firstParent || undefined;
}

export function getMarketplacePriceSummary(product: ProductVariantHost | null | undefined): MarketplacePriceSummary {
  if (!product) {
    return {
      kind: 'unavailable',
      label: 'Unavailable',
      minPrice: 0,
      maxPrice: 0,
      sortPrice: Number.MAX_SAFE_INTEGER,
      activeVariantCount: 0,
      purchasableVariantCount: 0,
      hasAnyPor: false,
    };
  }

  if (!hasProductVariants(product)) {
    const isPor = Boolean(product.priceOnRequest) || !(Number(product.price) > 0);
    const available = isProductAvailable(product);
    if (isPor) {
      return {
        kind: 'por',
        label: 'Price on Request',
        minPrice: 0,
        maxPrice: 0,
        sortPrice: Number.MAX_SAFE_INTEGER,
        activeVariantCount: 1,
        purchasableVariantCount: available ? 1 : 0,
        hasAnyPor: true,
      };
    }
    const price = Number(product.price || 0);
    return {
      kind: 'single',
      label: formatINR(price),
      minPrice: price,
      maxPrice: price,
      sortPrice: price,
      activeVariantCount: 1,
      purchasableVariantCount: available ? 1 : 0,
      hasAnyPor: false,
    };
  }

  const activeVariants = getActiveVariants(product);
  const purchasableVariants = activeVariants.filter((v) => isVariantPurchasable(product, v));

  if (activeVariants.length === 0) {
    return {
      kind: 'unavailable',
      label: 'Currently Unavailable',
      minPrice: 0,
      maxPrice: 0,
      sortPrice: Number.MAX_SAFE_INTEGER,
      activeVariantCount: 0,
      purchasableVariantCount: 0,
      hasAnyPor: false,
    };
  }

  // Prefer purchasable active variants for range display when any are in stock,
  // falling back to all active variants so OOS catalog previews still reflect real pricing.
  const pricingPool = purchasableVariants.length > 0 ? purchasableVariants : activeVariants;
  const standardPrices: number[] = [];
  let hasAnyPor = false;

  for (const variant of pricingPool) {
    if (isVariantPor(product, variant)) {
      hasAnyPor = true;
    } else {
      const p = getVariantPrice(product, variant);
      if (p > 0) {
        standardPrices.push(p);
      } else {
        hasAnyPor = true;
      }
    }
  }

  if (standardPrices.length === 0) {
    return {
      kind: 'por',
      label: 'Price on Request',
      minPrice: 0,
      maxPrice: 0,
      sortPrice: Number.MAX_SAFE_INTEGER,
      activeVariantCount: activeVariants.length,
      purchasableVariantCount: purchasableVariants.length,
      hasAnyPor: true,
    };
  }

  const minPrice = Math.min(...standardPrices);
  const maxPrice = Math.max(...standardPrices);

  if (hasAnyPor) {
    return {
      kind: 'starting_por',
      label: `From ${formatINR(minPrice)}`,
      minPrice,
      maxPrice,
      sortPrice: minPrice,
      activeVariantCount: activeVariants.length,
      purchasableVariantCount: purchasableVariants.length,
      hasAnyPor: true,
    };
  }

  if (minPrice === maxPrice) {
    return {
      kind: 'fixed',
      label: formatINR(minPrice),
      minPrice,
      maxPrice,
      sortPrice: minPrice,
      activeVariantCount: activeVariants.length,
      purchasableVariantCount: purchasableVariants.length,
      hasAnyPor: false,
    };
  }

  return {
    kind: 'range',
    label: `${formatINR(minPrice)} – ${formatINR(maxPrice)}`,
    minPrice,
    maxPrice,
    sortPrice: minPrice,
    activeVariantCount: activeVariants.length,
    purchasableVariantCount: purchasableVariants.length,
    hasAnyPor: false,
  };
}

export function productMatchesSearchQuery(
  product: (ProductVariantHost & { scientificName?: string; brand?: string; shortDesc?: string; category?: string }) | null | undefined,
  rawQuery: string,
): boolean {
  const q = String(rawQuery || '').trim().toLowerCase();
  if (!q) return true;
  if (!product) return false;

  if (
    String(product.name || '').toLowerCase().includes(q) ||
    String(product.id || '').toLowerCase().includes(q) ||
    String(product.sku || '').toLowerCase().includes(q) ||
    String(product.scientificName || '').toLowerCase().includes(q) ||
    String(product.brand || '').toLowerCase().includes(q) ||
    String(product.shortDesc || '').toLowerCase().includes(q) ||
    String(product.category || '').toLowerCase().includes(q)
  ) {
    return true;
  }

  if (Array.isArray(product.variants)) {
    return product.variants.some(
      (v) =>
        String(v.name || '').toLowerCase().includes(q) ||
        String(v.sku || '').toLowerCase().includes(q) ||
        String(v.id || '').toLowerCase().includes(q),
    );
  }

  return false;
}

/**
 * Normalizes and validates admin product variant payloads before database persistence.
 * Enforces unique variant IDs, required & unique variant SKUs (non-colliding with parent or siblings),
 * valid POR vs numeric price, and non-negative integer stock quantities.
 */
export function validateProductVariantsPayload(input: {
  hasVariants?: boolean;
  variants?: ProductVariantInput[] | null;
  parentSku?: string;
  requireSku?: boolean;
}): VariantValidationResult {
  const hasVariants = Boolean(input.hasVariants);
  if (!hasVariants) {
    return {
      ok: true,
      hasVariants: false,
      variants: [],
      aggregateStock: 0,
      anyPurchasable: false,
    };
  }

  const rawVariants = Array.isArray(input.variants) ? input.variants : [];
  if (rawVariants.length === 0) {
    return {
      ok: false,
      error: 'Multi-variant products must define at least one variant.',
    };
  }

  const normalizedParentSku = normalizeSkuKey(input.parentSku);
  const seenIds = new Set<string>();
  const seenSkus = new Set<string>();
  const normalized: NormalizedProductVariant[] = [];
  const fieldErrors: Record<string, string> = {};

  for (let i = 0; i < rawVariants.length; i++) {
    const raw = rawVariants[i] || {};
    const name = String(raw.name ?? '').trim();
    if (!name) {
      return {
        ok: false,
        error: `Variant #${i + 1}: Variant name is required.`,
        fieldErrors: { [`variants.${i}.name`]: 'Variant name is required.' },
      };
    }

    const id = sanitizeVariantId(raw.id || name, `variant-${i + 1}`);
    if (seenIds.has(id)) {
      return {
        ok: false,
        error: `Duplicate variant identifier "${id}" (${name}). Give each variant a distinct name or ID.`,
        fieldErrors: { [`variants.${i}.name`]: 'Duplicate variant identifier.' },
      };
    }
    seenIds.add(id);

    const sku = cleanSku(raw.sku);
    const skuKey = normalizeSkuKey(sku);
    if (input.requireSku !== false && !sku) {
      return {
        ok: false,
        error: `Variant "${name}": Unique SKU is required.`,
        fieldErrors: { [`variants.${i}.sku`]: 'SKU is required.' },
      };
    }

    if (skuKey) {
      if (normalizedParentSku && skuKey === normalizedParentSku) {
        return {
          ok: false,
          error: `Variant "${name}" SKU "${sku}" cannot match the parent product SKU.`,
          fieldErrors: { [`variants.${i}.sku`]: 'Must differ from parent SKU.' },
        };
      }
      if (seenSkus.has(skuKey)) {
        return {
          ok: false,
          error: `Duplicate variant SKU "${sku}". Every variant must have a unique SKU.`,
          fieldErrors: { [`variants.${i}.sku`]: 'Duplicate SKU within product.' },
        };
      }
      seenSkus.add(skuKey);
    }

    const isPor = raw.priceType === 'por' || raw.priceOnRequest === true;
    const priceType: VariantPriceType = isPor ? 'por' : 'standard';

    let price = 0;
    if (!isPor) {
      const parsedPrice = Number(raw.price);
      if (raw.price === '' || raw.price === undefined || raw.price === null || !Number.isFinite(parsedPrice) || parsedPrice < 0) {
        return {
          ok: false,
          error: `Variant "${name}": Enter a valid non-negative price or select Price on Request.`,
          fieldErrors: { [`variants.${i}.price`]: 'Valid price >= 0 required.' },
        };
      }
      price = Math.round(parsedPrice * 100) / 100;
    }

    const rawStockValue = raw.stock !== undefined && raw.stock !== '' ? raw.stock : raw.stockCount;
    const parsedStock = Number(rawStockValue ?? 0);
    if (!Number.isFinite(parsedStock) || parsedStock < 0 || !Number.isInteger(parsedStock)) {
      return {
        ok: false,
        error: `Variant "${name}": Stock quantity must be a whole number >= 0.`,
        fieldErrors: { [`variants.${i}.stock`]: 'Whole number >= 0 required.' },
      };
    }

    const isActive = raw.isActive !== false;
    const stock = parsedStock;
    const inStock = isActive && stock > 0 && raw.inStock !== false;
    const image = typeof raw.image === 'string' && raw.image.trim() ? raw.image.trim() : undefined;

    normalized.push({
      id,
      name,
      sku,
      priceType,
      priceOnRequest: isPor,
      price,
      stock,
      inStock,
      isActive,
      ...(image ? { image } : {}),
      ...(raw.specs && typeof raw.specs === 'object' ? { specs: raw.specs } : {}),
      ...(raw.warranty && typeof raw.warranty === 'object' ? { warranty: raw.warranty } : {}),
    });
  }

  const aggregateStock = normalized.reduce((sum, v) => (v.isActive ? sum + v.stock : sum), 0);
  const anyPurchasable = normalized.some((v) => v.isActive && v.stock > 0 && v.inStock);

  return {
    ok: true,
    hasVariants: true,
    variants: normalized,
    aggregateStock,
    anyPurchasable,
    ...(Object.keys(fieldErrors).length ? {} : {}),
  };
}
