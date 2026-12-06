'use client';

import React, { createContext, useContext, useEffect, useState } from 'react';
import { Product, ProductVariant, PRODUCTS } from '@/lib/data/products';
import { resolveProductImage } from '@/lib/resolveProductImage';
import {
  buildCompositeCartItemId,
  getVariantPrice,
  getVariantStockInfo,
  hasProductVariants,
  isVariantPor,
  isVariantPurchasable,
  parseCompositeCartItemId,
  resolveVariantImage,
} from '@/lib/variants';

export interface CartItem {
  product: Product;
  quantity: number;
  parentProductId?: string;
  variantId?: string;
  variantName?: string;
  sku?: string;
}

export interface FlyingItem {
  id: number;
  image: string;
  startX: number;
  startY: number;
}

interface CartContextType {
  cart: CartItem[];
  addToCart: (
    product: Product,
    quantity?: number,
    event?: React.MouseEvent,
    selectedVariant?: ProductVariant
  ) => void;
  removeFromCart: (productId: string) => void;
  updateQuantity: (productId: string, quantity: number) => void;
  clearCart: () => void;
  cartCount: number;
  cartTotal: number;
  isCartOpen: boolean;
  setIsCartOpen: (open: boolean) => void;
  flyingItems: FlyingItem[];
  cartIconBouncing: boolean;
}

const CartContext = createContext<CartContextType | undefined>(undefined);

function buildCartItemMeta(
  rawProduct: Product,
  explicitVariant?: ProductVariant,
  existingMeta?: Partial<CartItem>
): { canonical: Product; parentProductId: string; variantId?: string; variantName?: string; sku?: string; maxStock?: number } | null {
  if (!rawProduct || !rawProduct.id) return null;

  const parsed = parseCompositeCartItemId(rawProduct.id);
  const parentId = existingMeta?.parentProductId || parsed.parentId;
  const staticBase = PRODUCTS.find((p) => p.id.toLowerCase() === parentId.toLowerCase());
  const sourceParent: Product =
    staticBase && (!rawProduct.variants || rawProduct.variants.length === 0)
      ? { ...staticBase, ...rawProduct, id: staticBase.id }
      : { ...rawProduct, id: parentId };

  const targetVariantId = explicitVariant?.id || existingMeta?.variantId || parsed.variantId;
  const variantFromList =
    explicitVariant ||
    (targetVariantId && Array.isArray(sourceParent.variants)
      ? sourceParent.variants.find((v) => v.id.toLowerCase() === targetVariantId.toLowerCase())
      : undefined);

  if (variantFromList) {
    if (!isVariantPurchasable(sourceParent, variantFromList)) {
      return null;
    }
    const por = isVariantPor(sourceParent, variantFromList);
    const unitPrice = por ? 0 : getVariantPrice(sourceParent, variantFromList);
    const stockInfo = getVariantStockInfo(sourceParent, variantFromList);
    const variantImg = resolveVariantImage(sourceParent, variantFromList);
    const compositeId = buildCompositeCartItemId(sourceParent.id, variantFromList.id);
    const baseName = sourceParent.name.includes(` — ${variantFromList.name}`)
      ? sourceParent.name.slice(0, sourceParent.name.lastIndexOf(` — ${variantFromList.name}`))
      : sourceParent.name;

    const canonical: Product = {
      ...sourceParent,
      id: compositeId,
      sku: variantFromList.sku || existingMeta?.sku || sourceParent.sku,
      name: `${baseName} — ${variantFromList.name}`,
      price: unitPrice,
      priceOnRequest: por,
      inStock: stockInfo.inStock,
      stockCount: stockInfo.tracked ? stockInfo.stock : sourceParent.stockCount,
      images: variantImg
        ? [variantImg, ...(sourceParent.images || []).filter((img) => img !== variantImg)]
        : sourceParent.images || [],
    };

    return {
      canonical,
      parentProductId: sourceParent.id,
      variantId: variantFromList.id,
      variantName: variantFromList.name,
      sku: variantFromList.sku || existingMeta?.sku || sourceParent.sku,
      maxStock: stockInfo.tracked ? stockInfo.stock : undefined,
    };
  }

  // Guard: multi-variant product cannot enter cart without a selected variant
  if (hasProductVariants(sourceParent)) {
    return null;
  }

  // Preserved composite ID for persisted MongoDB variant cart items when parent variants[] wasn't bundled on product
  if (parsed.variantId) {
    const stockInfo = getVariantStockInfo(rawProduct, undefined);
    return {
      canonical: {
        ...rawProduct,
        id: buildCompositeCartItemId(parentId, parsed.variantId),
      },
      parentProductId: parentId,
      variantId: parsed.variantId,
      variantName: existingMeta?.variantName,
      sku: existingMeta?.sku || rawProduct.sku,
      maxStock: typeof rawProduct.stockCount === 'number' ? rawProduct.stockCount : stockInfo.tracked ? stockInfo.stock : undefined,
    };
  }

  const singleStockInfo = getVariantStockInfo(sourceParent, undefined);
  return {
    canonical: {
      ...sourceParent,
      price: sourceParent.priceOnRequest ? 0 : sourceParent.price,
    },
    parentProductId: sourceParent.id,
    sku: existingMeta?.sku || sourceParent.sku,
    maxStock: singleStockInfo.tracked ? singleStockInfo.stock : undefined,
  };
}

export function CartProvider({ children }: { children: React.ReactNode }) {
  const [cart, setCart] = useState<CartItem[]>([]);
  const [isCartOpen, setIsCartOpen] = useState(false);
  const [flyingItems, setFlyingItems] = useState<FlyingItem[]>([]);
  const [cartIconBouncing, setCartIconBouncing] = useState(false);
  const [isMounted, setIsMounted] = useState(false);

  useEffect(() => {
    setIsMounted(true);
    try {
      const saved = localStorage.getItem('marine_cart');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          const reconciled: CartItem[] = [];
          for (const item of parsed as CartItem[]) {
            if (!item?.product) continue;
            const built = buildCartItemMeta(item.product, undefined, item);
            if (!built) continue;
            const safeQty =
              typeof built.maxStock === 'number' && built.maxStock > 0
                ? Math.min(Math.max(1, Number(item.quantity || 1)), built.maxStock)
                : Math.max(1, Number(item.quantity || 1));
            reconciled.push({
              product: built.canonical,
              quantity: safeQty,
              parentProductId: built.parentProductId,
              variantId: built.variantId,
              variantName: built.variantName,
              sku: built.sku,
            });
          }
          setCart(reconciled);
        }
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    if (isMounted) {
      try {
        localStorage.setItem('marine_cart', JSON.stringify(cart));
      } catch {
        // ignore
      }
    }
  }, [cart, isMounted]);

  const addToCart = (
    product: Product,
    quantity = 1,
    event?: React.MouseEvent,
    selectedVariant?: ProductVariant
  ) => {
    const built = buildCartItemMeta(product, selectedVariant);
    if (!built) {
      return;
    }

    const { canonical, parentProductId, variantId, variantName, sku, maxStock } = built;
    const requestedQty = Math.max(1, Math.floor(quantity || 1));
    const resolved = resolveProductImage(canonical);

    // 1. Trigger Fly-to-Cart Animation if click coordinates exist
    if (event) {
      const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
      const startX = rect.left + rect.width / 2;
      const startY = rect.top + rect.height / 2;
      const newFlyItem: FlyingItem = {
        id: Date.now() + Math.random(),
        image: resolved.hasRealPhoto ? resolved.src : '',
        startX,
        startY,
      };

      setFlyingItems((prev) => [...prev, newFlyItem]);

      setTimeout(() => {
        setFlyingItems((prev) => prev.filter((item) => item.id !== newFlyItem.id));
        setCartIconBouncing(true);
        setTimeout(() => setCartIconBouncing(false), 600);
      }, 750);
    } else {
      setCartIconBouncing(true);
      setTimeout(() => setCartIconBouncing(false), 600);
    }

    // 2. Update cart items with canonical product & explicit variant metadata
    setCart((prev) => {
      const existing = prev.find((item) => item.product.id === canonical.id);
      if (existing) {
        const nextQty = existing.quantity + requestedQty;
        const clampedQty = typeof maxStock === 'number' ? Math.min(nextQty, Math.max(1, maxStock)) : nextQty;
        return prev.map((item) =>
          item.product.id === canonical.id
            ? {
                ...item,
                product: canonical,
                quantity: clampedQty,
                parentProductId,
                variantId,
                variantName,
                sku,
              }
            : item
        );
      }
      const initialQty = typeof maxStock === 'number' ? Math.min(requestedQty, Math.max(1, maxStock)) : requestedQty;
      return [
        ...prev,
        {
          product: canonical,
          quantity: initialQty,
          parentProductId,
          variantId,
          variantName,
          sku,
        },
      ];
    });
  };

  const removeFromCart = (productId: string) => {
    setCart((prev) => prev.filter((item) => item.product.id !== productId));
  };

  const updateQuantity = (productId: string, quantity: number) => {
    if (quantity <= 0) {
      removeFromCart(productId);
      return;
    }
    setCart((prev) =>
      prev.map((item) => {
        if (item.product.id !== productId) return item;
        const maxStock = typeof item.product.stockCount === 'number' ? item.product.stockCount : undefined;
        const safeQty =
          typeof maxStock === 'number' && maxStock > 0
            ? Math.min(Math.floor(quantity), maxStock)
            : Math.floor(quantity);
        return { ...item, quantity: Math.max(1, safeQty) };
      })
    );
  };

  const clearCart = () => setCart([]);

  const cartCount = cart.reduce((total, item) => total + item.quantity, 0);
  const cartTotal = cart.reduce(
    (total, item) => total + item.product.price * item.quantity,
    0
  );

  return (
    <CartContext.Provider
      value={{
        cart,
        addToCart,
        removeFromCart,
        updateQuantity,
        clearCart,
        cartCount,
        cartTotal,
        isCartOpen,
        setIsCartOpen,
        flyingItems,
        cartIconBouncing,
      }}
    >
      {children}
    </CartContext.Provider>
  );
}

export function useCart() {
  const context = useContext(CartContext);
  if (!context) {
    throw new Error('useCart must be used within a CartProvider');
  }
  return context;
}
