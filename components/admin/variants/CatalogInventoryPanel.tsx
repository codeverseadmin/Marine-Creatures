'use client';

import React, { useCallback, useEffect, useState } from 'react';
import type { Product } from '@/lib/data/products';
import {
  getEffectiveProductStock,
  getVariantPrice,
  getVariantStockInfo,
  hasProductVariants,
  isVariantActive,
  isVariantPor,
} from '@/lib/variants';

interface InventoryCounts {
  inStock: number;
  lowStock: number;
  outOfStock: number;
  quarantine: number;
}

interface CatalogInventoryPanelProps {
  showToast: (msg: string) => void;
  onInventoryMutated?: () => void;
}

export function CatalogInventoryPanel({ showToast, onInventoryMutated }: CatalogInventoryPanelProps) {
  const [items, setItems] = useState<Product[]>([]);
  const [counts, setCounts] = useState<InventoryCounts>({
    inStock: 0,
    lowStock: 0,
    outOfStock: 0,
    quarantine: 0,
  });
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [filter, setFilter] = useState<'all' | 'available' | 'low_stock' | 'out_of_stock' | 'quarantine'>('all');
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [draftStocks, setDraftStocks] = useState<Record<string, number>>({});
  const [savingKey, setSavingKey] = useState<string | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search.trim()), 250);
    return () => clearTimeout(t);
  }, [search]);

  const fetchInventory = useCallback(async () => {
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (debouncedSearch) qs.set('search', debouncedSearch);
      if (filter !== 'all') qs.set('filter', filter);
      qs.set('limit', '100');

      const res = await fetch(`/api/admin/inventory?${qs.toString()}`, { credentials: 'include' });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || `Failed to load inventory (HTTP ${res.status})`);
      }

      const list: Product[] = Array.isArray(json.data) ? json.data : [];
      setItems(list);
      if (json.counts) setCounts(json.counts);

      // Seed editable stock inputs and auto-expand multi-variant matches during search
      const nextDrafts: Record<string, number> = {};
      const nextExpanded: Record<string, boolean> = {};
      list.forEach((p) => {
        if (hasProductVariants(p) && Array.isArray(p.variants)) {
          if (debouncedSearch || filter === 'low_stock' || filter === 'out_of_stock') {
            nextExpanded[p.id] = true;
          }
          p.variants.forEach((v) => {
            const info = getVariantStockInfo(p, v);
            nextDrafts[`${p.id}__${v.id}`] = info.stock;
          });
        } else {
          nextDrafts[p.id] = typeof p.stockCount === 'number' ? p.stockCount : 0;
        }
      });
      setDraftStocks(nextDrafts);
      if (Object.keys(nextExpanded).length > 0) {
        setExpandedIds((prev) => ({ ...nextExpanded, ...prev }));
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to load inventory');
    } finally {
      setIsLoading(false);
    }
  }, [debouncedSearch, filter]);

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (active) {
        setIsLoading(true);
        void fetchInventory();
      }
    });
    return () => {
      active = false;
    };
  }, [fetchInventory]);

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const handleSaveSingleStock = async (product: Product, nextStock?: number, nextInStock?: boolean) => {
    const key = product.id;
    const stockVal = Math.max(0, Math.floor(nextStock ?? draftStocks[key] ?? product.stockCount ?? 0));
    setSavingKey(key);
    try {
      const res = await fetch('/api/admin/inventory', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          id: product.id,
          stockCount: stockVal,
          ...(typeof nextInStock === 'boolean' ? { inStock: nextInStock } : {}),
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || `HTTP ${res.status}`);
      }
      showToast(`✓ Saved inventory for "${product.name}" (${stockVal} units)`);
      setIsLoading(true);
      await fetchInventory();
      onInventoryMutated?.();
    } catch (err: unknown) {
      showToast(`⚠️ ${err instanceof Error ? err.message : 'Failed to update stock'}`);
    } finally {
      setSavingKey(null);
    }
  };

  const handleSaveVariant = async (
    product: Product,
    variantId: string,
    payload: { stock?: number; isActive?: boolean },
  ) => {
    const key = `${product.id}__${variantId}`;
    setSavingKey(key);
    try {
      const res = await fetch('/api/admin/inventory', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          id: product.id,
          variantId,
          ...payload,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || `HTTP ${res.status}`);
      }
      showToast(`✓ Updated variant stock/status for "${product.name}"`);
      setIsLoading(true);
      await fetchInventory();
      onInventoryMutated?.();
    } catch (err: unknown) {
      showToast(`⚠️ ${err instanceof Error ? err.message : 'Failed to update variant inventory'}`);
    } finally {
      setSavingKey(null);
    }
  };

  const filterCards: Array<{
    id: typeof filter;
    label: string;
    count: number;
    tone: string;
  }> = [
    { id: 'all', label: 'All Inventory', count: counts.inStock + counts.outOfStock, tone: 'cyan' },
    { id: 'available', label: 'In Stock', count: counts.inStock, tone: 'emerald' },
    { id: 'low_stock', label: 'Low Stock (≤5)', count: counts.lowStock, tone: 'amber' },
    { id: 'out_of_stock', label: 'Out of Stock', count: counts.outOfStock, tone: 'rose' },
    { id: 'quarantine', label: 'Quarantined', count: counts.quarantine, tone: 'blue' },
  ];

  return (
    <div className="space-y-4">
      {/* Telemetry Filter Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
        {filterCards.map((card) => (
          <button
            key={card.id}
            type="button"
            onClick={() => setFilter(card.id)}
            className={`p-3.5 rounded-xl border text-left transition-all ${
              filter === card.id
                ? 'bg-cyan-500/10 border-cyan-500/40 text-cyan-300 shadow-sm'
                : 'bg-[#070d14] border-slate-800/80 hover:border-slate-700 text-slate-300'
            }`}
          >
            <div className="text-[10px] font-mono text-slate-400 uppercase tracking-wider">{card.label}</div>
            <div className="text-xl font-bold font-mono text-white mt-1">{card.count}</div>
          </button>
        ))}
      </div>

      {/* Search Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-[#070d14] border border-slate-800/80 rounded-2xl p-3.5">
        <div className="relative flex-1">
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by product name, parent SKU, variant SKU (e.g. AG-30), or variant name..."
            className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3.5 py-2 text-xs text-white placeholder:text-slate-500 focus:border-cyan-400 focus:outline-none"
          />
        </div>
        <button
          type="button"
          onClick={fetchInventory}
          className="px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs font-semibold text-slate-300 shrink-0"
        >
          Refresh Stock
        </button>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-300">
          {error}
        </div>
      )}

      {isLoading ? (
        <div className="rounded-2xl border border-slate-800 bg-[#070d14] p-8 text-center text-xs text-slate-400">
          Loading authoritative catalog &amp; variant stock...
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-2xl border border-slate-800 bg-[#070d14] p-8 text-center text-xs text-slate-400">
          No matching products or variants found for this inventory filter.
        </div>
      ) : (
        <div className="space-y-3">
          {items.map((product) => {
            const isMulti = hasProductVariants(product);
            const variants = Array.isArray(product.variants) ? product.variants : [];
            const stockSummary = getEffectiveProductStock(product);
            const isExpanded = Boolean(expandedIds[product.id]);

            return (
              <div
                key={product.id}
                className="rounded-2xl border border-slate-800/85 bg-[#070d14] overflow-hidden"
              >
                <div className="p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                  <div className="flex items-start gap-3 min-w-0">
                    {isMulti && (
                      <button
                        type="button"
                        onClick={() => toggleExpand(product.id)}
                        className="mt-0.5 w-7 h-7 rounded-lg bg-slate-900 border border-slate-700 text-slate-300 hover:text-white flex items-center justify-center text-xs shrink-0"
                        aria-label={isExpanded ? 'Collapse variants' : 'Expand variants'}
                      >
                        {isExpanded ? '▾' : '▸'}
                      </button>
                    )}
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-sm text-white truncate">{product.name}</span>
                        {isMulti ? (
                          <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-full bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">
                            {variants.length} Variants • Variant-Managed
                          </span>
                        ) : (
                          <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-slate-900 text-slate-400 border border-slate-800">
                            SKU: {product.sku || product.id}
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5 font-mono">
                        {product.categoryLabel || product.category} • ID: {product.id}
                      </div>
                    </div>
                  </div>

                  {isMulti ? (
                    <div className="flex flex-wrap items-center gap-3 shrink-0">
                      <div className="text-right">
                        <div className="text-[10px] uppercase tracking-wider text-slate-400">
                          Aggregate Active Stock
                        </div>
                        <div
                          className={`text-sm font-mono font-bold ${
                            stockSummary.outOfStock
                              ? 'text-rose-400'
                              : stockSummary.lowStock
                                ? 'text-amber-300'
                                : 'text-emerald-400'
                          }`}
                        >
                          {stockSummary.totalStock} units
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => toggleExpand(product.id)}
                        className="px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs font-semibold text-cyan-300"
                      >
                        {isExpanded ? 'Hide Variants' : `Manage ${variants.length} Variants`}
                      </button>
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <span
                        className={`text-[10px] font-bold uppercase px-2 py-1 rounded-lg border ${
                          stockSummary.outOfStock
                            ? 'bg-rose-500/10 text-rose-300 border-rose-500/30'
                            : stockSummary.lowStock
                              ? 'bg-amber-500/10 text-amber-300 border-amber-500/30'
                              : 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                        }`}
                      >
                        {stockSummary.outOfStock
                          ? 'Out of Stock'
                          : stockSummary.lowStock
                            ? 'Low Stock'
                            : 'In Stock'}
                      </span>
                      <input
                        type="number"
                        min={0}
                        step={1}
                        value={draftStocks[product.id] ?? product.stockCount ?? 0}
                        onChange={(e) =>
                          setDraftStocks((prev) => ({
                            ...prev,
                            [product.id]: Math.max(0, Math.floor(Number(e.target.value || 0))),
                          }))
                        }
                        className="w-20 rounded-xl bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs font-mono text-white text-center"
                      />
                      <button
                        type="button"
                        disabled={savingKey === product.id}
                        onClick={() => handleSaveSingleStock(product)}
                        className="px-3 py-1.5 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-bold disabled:opacity-50"
                      >
                        {savingKey === product.id ? 'Saving...' : 'Save'}
                      </button>
                    </div>
                  )}
                </div>

                {/* Expanded Per-Variant Inventory Rows */}
                {isMulti && isExpanded && (
                  <div className="border-t border-slate-800/80 bg-slate-950/60 divide-y divide-slate-800/60">
                    {variants.map((variant) => {
                      const key = `${product.id}__${variant.id}`;
                      const vActive = isVariantActive(variant);
                      const vStockInfo = getVariantStockInfo(product, variant);
                      const draftVal = draftStocks[key] ?? vStockInfo.stock;
                      const vPor = isVariantPor(product, variant);
                      const vPrice = getVariantPrice(product, variant);

                      return (
                        <div
                          key={variant.id}
                          className={`px-4 py-3 flex flex-col md:flex-row md:items-center justify-between gap-3 ${
                            !vActive ? 'opacity-65' : ''
                          }`}
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <span className="text-xs font-semibold text-white">{variant.name}</span>
                            <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-slate-900 text-cyan-300 border border-slate-800">
                              {variant.sku || variant.id}
                            </span>
                            <span className="text-xs font-mono text-slate-300">
                              {vPor ? 'POR' : `₹${vPrice.toLocaleString('en-IN')}`}
                            </span>
                          </div>

                          <div className="flex flex-wrap items-center gap-2 shrink-0">
                            {!vActive ? (
                              <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded bg-slate-800 text-slate-400 border border-slate-700">
                                INACTIVE
                              </span>
                            ) : vStockInfo.stock <= 0 || variant.inStock === false ? (
                              <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded bg-rose-500/15 text-rose-300 border border-rose-500/30">
                                OUT OF STOCK
                              </span>
                            ) : vStockInfo.stock <= 5 ? (
                              <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30">
                                LOW STOCK
                              </span>
                            ) : (
                              <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                                IN STOCK
                              </span>
                            )}

                            <button
                              type="button"
                              disabled={savingKey === key}
                              onClick={() =>
                                handleSaveVariant(product, variant.id, { isActive: !vActive })
                              }
                              className={`px-2.5 py-1.5 rounded-lg border text-[11px] font-semibold transition-colors ${
                                vActive
                                  ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                                  : 'bg-slate-900 border-slate-700 text-slate-400'
                              }`}
                            >
                              {vActive ? 'Active' : 'Inactive'}
                            </button>

                            <input
                              type="number"
                              min={0}
                              step={1}
                              value={draftVal}
                              onChange={(e) =>
                                setDraftStocks((prev) => ({
                                  ...prev,
                                  [key]: Math.max(0, Math.floor(Number(e.target.value || 0))),
                                }))
                              }
                              className="w-20 rounded-lg bg-slate-900 border border-slate-700 px-2 py-1 text-xs font-mono text-white text-center"
                            />

                            <button
                              type="button"
                              disabled={savingKey === key}
                              onClick={() =>
                                handleSaveVariant(product, variant.id, { stock: draftVal })
                              }
                              className="px-3 py-1.5 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-[11px] font-bold disabled:opacity-50"
                            >
                              {savingKey === key ? '...' : 'Update'}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
