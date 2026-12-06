'use client';

import React, { useMemo, useState } from 'react';
import {
  cleanSku,
  getMarketplacePriceSummary,
  normalizeSkuKey,
  sanitizeVariantId,
  validateProductVariantsPayload,
  type ProductVariantInput,
} from '@/lib/variants';
import { optimizeImageForUpload } from '@/lib/image-optimizer';
import { uploadFileChunked } from '@/lib/services/chunked-upload';

export interface VariantManagerSectionProps {
  hasVariants: boolean;
  onHasVariantsChange: (next: boolean) => void;
  variants: ProductVariantInput[];
  onVariantsChange: (next: ProductVariantInput[]) => void;
  parentSku?: string;
  parentImages?: string[];
  referencedVariantIds?: string[];
  savedVariantIds?: string[];
  compact?: boolean;
}

export function VariantManagerSection({
  hasVariants,
  onHasVariantsChange,
  variants,
  onVariantsChange,
  parentSku = '',
  parentImages = [],
  referencedVariantIds = [],
  savedVariantIds = [],
  compact = false,
}: VariantManagerSectionProps) {
  const [uploadingIndex, setUploadingIndex] = useState<number | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const referencedSet = useMemo(() => new Set(referencedVariantIds), [referencedVariantIds]);
  const savedSet = useMemo(() => new Set(savedVariantIds), [savedVariantIds]);

  const skuOccurrences = useMemo(() => {
    const counts = new Map<string, number>();
    const pKey = normalizeSkuKey(parentSku);
    if (pKey) counts.set(pKey, (counts.get(pKey) || 0) + 1);
    variants.forEach((v) => {
      const k = normalizeSkuKey(v.sku);
      if (k) counts.set(k, (counts.get(k) || 0) + 1);
    });
    return counts;
  }, [variants, parentSku]);

  const previewSummary = useMemo(() => {
    return getMarketplacePriceSummary({
      hasVariants,
      variants,
    });
  }, [hasVariants, variants]);

  const activeStockTotal = useMemo(() => {
    return variants.reduce((sum, v) => {
      if (v.isActive === false) return sum;
      const n = Number(v.stock ?? v.stockCount ?? 0);
      return sum + (Number.isFinite(n) && n > 0 ? Math.floor(n) : 0);
    }, 0);
  }, [variants]);

  const variantValidation = useMemo(() => {
    if (!hasVariants) return null;
    return validateProductVariantsPayload({
      hasVariants: true,
      variants,
      parentSku,
    });
  }, [hasVariants, variants, parentSku]);

  const handleToggleHasVariants = (next: boolean) => {
    onHasVariantsChange(next);
    if (next && variants.length === 0) {
      const baseSku = cleanSku(parentSku);
      onVariantsChange([
        {
          id: 'variant-1',
          name: '',
          sku: baseSku ? `${baseSku}-V1` : '',
          priceType: 'standard',
          priceOnRequest: false,
          price: '',
          stock: 0,
          inStock: false,
          isActive: true,
          image: '',
        },
      ]);
    }
  };

  const handleAddVariant = () => {
    const idx = variants.length + 1;
    onVariantsChange([
      ...variants,
      {
        id: `variant-${idx}`,
        name: '',
        sku: '',
        priceType: 'standard',
        priceOnRequest: false,
        price: '',
        stock: 0,
        inStock: false,
        isActive: true,
        image: '',
      },
    ]);
  };

  const updateVariantAt = (index: number, patch: Partial<ProductVariantInput>) => {
    const next = variants.map((v, i) => {
      if (i !== index) return v;
      const merged = { ...v, ...patch };
      // Auto-derive slug ID only for newly created unsaved variants; never rewrite persisted IDs on rename
      if (
        patch.name !== undefined &&
        !savedSet.has(String(v.id || '')) &&
        !referencedSet.has(String(v.id || '')) &&
        (!v.id || v.id === sanitizeVariantId(String(v.name || '')) || v.id.startsWith('variant-') || v.id === 'standard')
      ) {
        merged.id = sanitizeVariantId(String(patch.name || ''), `variant-${index + 1}`);
      }
      const stockNum = Number(merged.stock ?? merged.stockCount ?? 0);
      const isAct = merged.isActive !== false;
      merged.inStock = isAct && Number.isFinite(stockNum) && stockNum > 0;
      if (merged.priceType === 'por' || merged.priceOnRequest) {
        merged.priceType = 'por';
        merged.priceOnRequest = true;
        merged.price = 0;
      } else {
        merged.priceType = 'standard';
        merged.priceOnRequest = false;
      }
      return merged;
    });
    onVariantsChange(next);
  };

  const removeVariantAt = (index: number) => {
    const target = variants[index];
    if (target?.id && referencedSet.has(target.id)) {
      return;
    }
    onVariantsChange(variants.filter((_, i) => i !== index));
  };

  const moveVariant = (index: number, direction: -1 | 1) => {
    const nextIdx = index + direction;
    if (nextIdx < 0 || nextIdx >= variants.length) return;
    const copy = [...variants];
    const [item] = copy.splice(index, 1);
    copy.splice(nextIdx, 0, item);
    onVariantsChange(copy);
  };

  const handleVariantImageUpload = async (index: number, file: File | undefined) => {
    if (!file) return;
    setUploadError(null);
    setUploadingIndex(index);
    try {
      const optimized = await optimizeImageForUpload(file, 1600, 0.85);
      let uploadedUrl: string | undefined;

      if (optimized.size > 2 * 1024 * 1024) {
        const result = await uploadFileChunked(optimized, {
          altText: variants[index]?.name || 'Product Variant',
        });
        if (!result?.success || !result?.url) {
          throw new Error('Chunked image upload failed');
        }
        uploadedUrl = result.url;
      } else {
        const formData = new FormData();
        formData.append('file', optimized);
        formData.append('type', 'image');
        const res = await fetch('/api/admin/upload', {
          method: 'POST',
          credentials: 'include',
          body: formData,
        });
        const json = await res.json();
        if (!res.ok || !json.success || !json.url) {
          throw new Error(json.error || `Upload failed (HTTP ${res.status})`);
        }
        uploadedUrl = json.url;
      }

      if (uploadedUrl) {
        updateVariantAt(index, { image: uploadedUrl });
      }
    } catch (err: unknown) {
      setUploadError(err instanceof Error ? err.message : 'Failed to upload variant image');
    } finally {
      setUploadingIndex(null);
    }
  };

  return (
    <div className="space-y-4 rounded-2xl border border-slate-700/60 bg-[#061420]/90 p-4 sm:p-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h4 className="text-sm font-bold text-white flex items-center gap-2">
            <span>Product Variants &amp; Independent SKUs</span>
            {hasVariants && (
              <span className="text-[11px] font-mono px-2 py-0.5 rounded-full bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">
                {variants.length} Variant{variants.length === 1 ? '' : 's'}
              </span>
            )}
          </h4>
          <p className="text-xs text-slate-400 mt-0.5">
            Does this product have multiple variants? Each variant manages its own SKU, price/POR, stock, status, and optional image.
          </p>
        </div>

        <div className="inline-flex rounded-xl bg-slate-900/90 border border-slate-700/70 p-1 shrink-0">
          <button
            type="button"
            onClick={() => handleToggleHasVariants(false)}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${
              !hasVariants
                ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-500/40 shadow-sm'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            No (Single Product)
          </button>
          <button
            type="button"
            onClick={() => handleToggleHasVariants(true)}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${
              hasVariants
                ? 'bg-cyan-500 text-slate-950 font-bold shadow-sm'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            Yes (Multiple Variants)
          </button>
        </div>
      </div>

      {!hasVariants ? (
        <div className="rounded-xl border border-slate-800/80 bg-slate-950/60 px-4 py-3 text-xs text-slate-400 flex items-center justify-between gap-3">
          <span>
            Single-item mode enabled. Storefront, cart, and checkout use this product&apos;s direct price, SKU, and stock quantity.
          </span>
          <button
            type="button"
            onClick={() => handleToggleHasVariants(true)}
            className="text-cyan-400 hover:text-cyan-300 font-semibold whitespace-nowrap"
          >
            Switch to Variants →
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          {/* Aggregate Parent Read-Only Summary */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 rounded-xl border border-cyan-500/20 bg-cyan-950/15 p-3">
            <div>
              <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                Storefront Display Price
              </div>
              <div className="text-sm font-bold text-cyan-300 mt-0.5">{previewSummary.label}</div>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                Aggregate Active Stock
              </div>
              <div className="text-sm font-bold text-white font-mono mt-0.5">{activeStockTotal} units</div>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                Parent Price / Stock Control
              </div>
              <div className="text-xs text-emerald-300 font-medium mt-0.5">
                Auto-managed from active variants
              </div>
            </div>
          </div>

          {uploadError && (
            <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {uploadError}
            </div>
          )}

          {variantValidation && !variantValidation.ok && (
            <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
              ⚠️ {variantValidation.error}
            </div>
          )}

          {/* Variant Cards */}
          <div className="space-y-3">
            {variants.map((variant, idx) => {
              const skuKey = normalizeSkuKey(variant.sku);
              const isDuplicateSku = Boolean(skuKey && (skuOccurrences.get(skuKey) || 0) > 1);
              const isPor = variant.priceType === 'por' || variant.priceOnRequest === true;
              const stockVal = variant.stock ?? variant.stockCount ?? 0;
              const stockNum = Number(stockVal);
              const isActive = variant.isActive !== false;
              const isLowStock = isActive && stockNum > 0 && stockNum <= 5;
              const isOos = !isActive || stockNum <= 0;
              const isOrderReferenced = Boolean(variant.id && referencedSet.has(variant.id));

              return (
                <div
                  key={`variant-row-${idx}`}
                  className={`rounded-xl border p-3.5 transition-colors ${
                    isActive
                      ? 'border-slate-700/80 bg-[#0a1a28]/90'
                      : 'border-slate-800/70 bg-slate-950/70 opacity-75'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-3 mb-3 border-b border-slate-800/70">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-xs font-mono font-bold text-slate-300 bg-slate-900 px-2 py-0.5 rounded-md border border-slate-700/60">
                        #{idx + 1}
                      </span>
                      <span className="text-xs font-semibold text-white">
                        {variant.name?.trim() || 'Untitled Variant'}
                      </span>
                      {variant.id && (
                        <span className="text-[10px] font-mono text-slate-400">id: {variant.id}</span>
                      )}
                      {!isActive ? (
                        <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-slate-800 text-slate-400 border border-slate-700">
                          Inactive
                        </span>
                      ) : isOos ? (
                        <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-rose-500/15 text-rose-300 border border-rose-500/30">
                          Out of Stock
                        </span>
                      ) : isLowStock ? (
                        <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30">
                          Low Stock
                        </span>
                      ) : (
                        <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                          Active &amp; In Stock
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => moveVariant(idx, -1)}
                        disabled={idx === 0 || uploadingIndex !== null}
                        title="Move Up"
                        className="px-2 py-1 rounded-lg bg-slate-900 border border-slate-700/70 text-xs text-slate-300 hover:text-white disabled:opacity-30"
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        onClick={() => moveVariant(idx, 1)}
                        disabled={idx === variants.length - 1 || uploadingIndex !== null}
                        title="Move Down"
                        className="px-2 py-1 rounded-lg bg-slate-900 border border-slate-700/70 text-xs text-slate-300 hover:text-white disabled:opacity-30"
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        onClick={() => removeVariantAt(idx)}
                        disabled={variants.length <= 1 || isOrderReferenced || uploadingIndex !== null}
                        title={
                          isOrderReferenced
                            ? 'Referenced by existing orders — mark Inactive instead of deleting'
                            : variants.length <= 1
                              ? 'Multi-variant products require at least one variant'
                              : 'Remove variant'
                        }
                        className="px-2.5 py-1 rounded-lg bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300 hover:bg-rose-500/20 disabled:opacity-35 disabled:cursor-not-allowed"
                      >
                        {isOrderReferenced ? 'In Orders' : 'Remove'}
                      </button>
                    </div>
                  </div>

                  <div className={`grid gap-3 ${compact ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-12'}`}>
                    {/* Name */}
                    <div className={compact ? '' : 'lg:col-span-3'}>
                      <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                        Variant Name *
                      </label>
                      <input
                        type="text"
                        value={variant.name ?? ''}
                        onChange={(e) => updateVariantAt(idx, { name: e.target.value })}
                        placeholder="e.g. 30 cm / 20 kg Bucket"
                        className="w-full rounded-xl bg-slate-950/90 border border-slate-700/80 px-3 py-2 text-xs text-white focus:border-cyan-400 focus:outline-none"
                      />
                    </div>

                    {/* SKU */}
                    <div className={compact ? '' : 'lg:col-span-2'}>
                      <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                        Unique SKU *
                      </label>
                      <input
                        type="text"
                        value={variant.sku ?? ''}
                        onChange={(e) => updateVariantAt(idx, { sku: e.target.value })}
                        placeholder="e.g. AG-30"
                        className={`w-full rounded-xl bg-slate-950/90 border px-3 py-2 text-xs font-mono text-white focus:outline-none ${
                          isDuplicateSku
                            ? 'border-rose-500 focus:border-rose-400'
                            : 'border-slate-700/80 focus:border-cyan-400'
                        }`}
                      />
                      {isDuplicateSku && (
                        <p className="text-[10px] text-rose-400 mt-0.5">Duplicate SKU</p>
                      )}
                    </div>

                    {/* Price Type & Price */}
                    <div className={compact ? '' : 'lg:col-span-3'}>
                      <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                        Pricing Type &amp; Amount *
                      </label>
                      <div className="flex gap-1.5">
                        <select
                          value={isPor ? 'por' : 'standard'}
                          onChange={(e) => {
                            const nextType = e.target.value === 'por' ? 'por' : 'standard';
                            updateVariantAt(idx, {
                              priceType: nextType,
                              priceOnRequest: nextType === 'por',
                              ...(nextType === 'por' ? { price: 0 } : {}),
                            });
                          }}
                          className="rounded-xl bg-slate-950/90 border border-slate-700/80 px-2.5 py-2 text-xs text-white focus:border-cyan-400 focus:outline-none"
                        >
                          <option value="standard">Fixed (₹)</option>
                          <option value="por">POR</option>
                        </select>
                        {isPor ? (
                          <div className="flex-1 rounded-xl bg-amber-500/10 border border-amber-500/30 px-3 py-2 text-xs font-semibold text-amber-300 flex items-center">
                            Price on Request
                          </div>
                        ) : (
                          <input
                            type="number"
                            min={0}
                            step="any"
                            value={variant.price ?? ''}
                            onChange={(e) =>
                              updateVariantAt(idx, {
                                price: e.target.value === '' ? '' : Number(e.target.value),
                              })
                            }
                            placeholder="1499"
                            className="flex-1 min-w-0 rounded-xl bg-slate-950/90 border border-slate-700/80 px-3 py-2 text-xs font-mono text-white focus:border-cyan-400 focus:outline-none"
                          />
                        )}
                      </div>
                    </div>

                    {/* Stock */}
                    <div className={compact ? '' : 'lg:col-span-2'}>
                      <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                        Stock Qty *
                      </label>
                      <input
                        type="number"
                        min={0}
                        step={1}
                        value={variant.stock ?? variant.stockCount ?? ''}
                        onChange={(e) =>
                          updateVariantAt(idx, {
                            stock: e.target.value === '' ? '' : Math.max(0, Math.floor(Number(e.target.value))),
                          })
                        }
                        onBlur={() => {
                          if (variant.stock === '' || (variant.stock === undefined && variant.stockCount === undefined)) {
                            updateVariantAt(idx, { stock: 0 });
                          }
                        }}
                        placeholder="0"
                        className="w-full rounded-xl bg-slate-950/90 border border-slate-700/80 px-3 py-2 text-xs font-mono text-white focus:border-cyan-400 focus:outline-none"
                      />
                    </div>

                    {/* Active Switch */}
                    <div className={compact ? '' : 'lg:col-span-2'}>
                      <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                        Availability
                      </label>
                      <button
                        type="button"
                        onClick={() => updateVariantAt(idx, { isActive: !isActive })}
                        className={`w-full rounded-xl border px-3 py-2 text-xs font-semibold transition-colors ${
                          isActive
                            ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                            : 'bg-slate-900 border-slate-700 text-slate-400'
                        }`}
                      >
                        {isActive ? '● Active' : '○ Inactive'}
                      </button>
                    </div>
                  </div>

                  {/* Variant Image (Optional) */}
                  <div className="mt-3 pt-3 border-t border-slate-800/70 flex flex-col sm:flex-row sm:items-center gap-2.5">
                    {variant.image ? (
                      <img
                        src={variant.image}
                        alt={variant.name || 'Variant preview'}
                        className="w-10 h-10 rounded-lg object-cover border border-slate-700 bg-slate-900 shrink-0"
                      />
                    ) : (
                      <div className="w-10 h-10 rounded-lg border border-dashed border-slate-700 bg-slate-900/60 flex items-center justify-center text-[10px] text-slate-500 shrink-0">
                        Img
                      </div>
                    )}
                    <div className="flex-1 flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        value={variant.image ?? ''}
                        onChange={(e) => updateVariantAt(idx, { image: e.target.value })}
                        placeholder="Optional variant image URL (falls back to parent gallery image)"
                        className="flex-1 min-w-[180px] rounded-xl bg-slate-950/90 border border-slate-700/80 px-3 py-1.5 text-xs text-slate-200 focus:border-cyan-400 focus:outline-none"
                      />
                      <label className="cursor-pointer px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs font-semibold text-cyan-300 transition-colors shrink-0">
                        {uploadingIndex === idx ? 'Uploading...' : 'Upload Image'}
                        <input
                          type="file"
                          accept="image/*"
                          className="hidden"
                          disabled={uploadingIndex === idx}
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            e.target.value = '';
                            handleVariantImageUpload(idx, f);
                          }}
                        />
                      </label>
                      {variant.image && (
                        <button
                          type="button"
                          onClick={() => updateVariantAt(idx, { image: '' })}
                          className="px-2.5 py-1.5 rounded-xl bg-slate-900 border border-slate-700 text-xs text-slate-400 hover:text-white"
                        >
                          Clear
                        </button>
                      )}
                    </div>
                    {parentImages.length > 0 && (
                      <div className="flex items-center gap-1 overflow-x-auto">
                        {parentImages.slice(0, 4).map((pImg, imgIdx) => (
                          <button
                            key={imgIdx}
                            type="button"
                            onClick={() => updateVariantAt(idx, { image: pImg })}
                            title="Use parent gallery image"
                            className={`w-7 h-7 rounded-md overflow-hidden border transition-all shrink-0 ${
                              variant.image === pImg
                                ? 'border-cyan-400 ring-1 ring-cyan-400'
                                : 'border-slate-700 opacity-70 hover:opacity-100'
                            }`}
                          >
                            <img src={pImg} alt="" className="w-full h-full object-cover" />
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          <button
            type="button"
            onClick={handleAddVariant}
            className="w-full py-2.5 rounded-xl border border-dashed border-cyan-500/45 bg-cyan-500/5 hover:bg-cyan-500/10 text-xs font-bold text-cyan-300 transition-colors"
          >
            + Add Another Variant
          </button>
        </div>
      )}
    </div>
  );
}
