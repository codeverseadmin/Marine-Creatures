'use client';

import React, { createContext, useContext, useEffect, useState, useCallback } from 'react';
import { Product } from '@/lib/data/products';

export type OrderProgressStep = 'placed' | 'quarantine' | 'packed' | 'dispatched' | 'delivered';

export interface OrderItem {
  product: Product;
  parentProductId?: string;
  variantId?: string;
  variantName?: string;
  sku?: string;
  quantity: number;
  priceOnRequest?: boolean;
  agreedUnitPrice?: number;
  pricingStatus?: 'STANDARD' | 'PENDING_POR' | 'AGREED';
  pricedAt?: string;
  pricedBy?: string;
  originalPriceStatus?: string;
  warranty?: {
    hasWarranty: boolean;
    provider?: 'manufacturer' | 'seller';
    durationValue?: number;
    durationUnit?: 'days' | 'months' | 'years';
    terms?: string;
  };
}

export interface StatusUpdateLog {
  status: OrderProgressStep;
  title: string;
  description: string;
  timestamp: string;
  completed: boolean;
}

export interface CustomerOrder {
  id: string; // e.g. MC-8921
  customerName: string;
  phone: string;
  address: string;
  city: string;
  pincode: string;
  orderNotes?: string;
  items: OrderItem[];
  subtotal?: number;
  totalAmount: number;
  currentStep: OrderProgressStep;
  statusHistory: StatusUpdateLog[];
  isShippedViaPartner?: boolean;
  fulfillmentType?: 'partner_shipment' | 'direct_delivery';
  awbNumber?: string;
  courierName?: string;
  estimatedDelivery: string;
  createdAt: string;
  isApproved?: boolean;
  approvedAt?: string;
  invoiceNumber?: string;
  invoiceToken?: string;
  coupon?: {
    couponId?: string;
    code: string;
    discountType: 'percentage' | 'fixed';
    discountValue: number;
    discountAmount: number;
    eligibleSubtotal: number;
    appliedAt: string;
    description?: string;
  };
  couponCode?: string;
  hasUnresolvedPorItems?: boolean;
  porPricingResolvedAt?: string;
  porPricingResolvedBy?: string;
  pricingVersion?: number;
  originalInvoiceNumber?: string;
  invoiceRevisions?: any[];
}

interface OrderContextType {
  orders: CustomerOrder[];
  activeOrder: CustomerOrder | null;
  setActiveOrder: React.Dispatch<React.SetStateAction<CustomerOrder | null>>;
  isTrackingOpen: boolean;
  setIsTrackingOpen: (open: boolean) => void;
  createOrder: (
    orderData: Omit<CustomerOrder, 'id' | 'currentStep' | 'statusHistory' | 'createdAt'> & {
      idempotencyKey?: string;
    }
  ) => Promise<{ success: boolean; data?: CustomerOrder; error?: string }>;
  updateOrderStatus: (orderId: string, nextStep: OrderProgressStep, note?: string) => Promise<void>;
  updateOrderTracking: (
    orderId: string,
    awbNumber: string,
    courierName: string,
    options?: { isShippedViaPartner?: boolean; estimatedDelivery?: string }
  ) => void;
  setOrderPorPricing: (
    orderId: string,
    items: Array<{ id: string; agreedUnitPrice: number }>,
    pricedBy?: string,
    expectedVersion?: number
  ) => Promise<{ success: boolean; data?: CustomerOrder; error?: string }>;
  approveOrder: (orderId: string, customInvoiceNum?: string) => void;
  deleteOrder: (orderId: string) => void;
  findOrder: (query: string) => CustomerOrder | undefined;
  refreshOrders: () => Promise<void>;
  ownerSignature: string | null;
  setOwnerSignature: (url: string | null) => void;
}

const OrderContext = createContext<OrderContextType | undefined>(undefined);

const STORAGE_KEY = 'mc_customer_orders_v1';

export const TRACKING_STEPS_META: Record<OrderProgressStep, { label: string; icon: string; description: string }> = {
  placed: {
    label: 'Order Confirmed',
    icon: '🧾',
    description: 'Order received and verified by Marine Creatures concierge.',
  },
  quarantine: {
    label: 'Quarantine Check',
    icon: '🔬',
    description: 'Specimen examined in closed-loop quarantine; active feeding verified.',
  },
  packed: {
    label: 'Thermal Pod Packed',
    icon: '📦',
    description: 'Sealed in oxygenated double-layer pouch inside insulated climate pod.',
  },
  dispatched: {
    label: 'Air Cargo Dispatched',
    icon: '✈️',
    description: 'Handed over to priority express airline cargo for fast transit.',
  },
  delivered: {
    label: 'Delivered Safely',
    icon: '🐠',
    description: 'Delivered to destination doorstep. 48-hr LAG guarantee active.',
  },
};

export function OrderProvider({ children }: { children: React.ReactNode }) {
  // Start empty — populated from localStorage/cloud to prevent demo data leaking to real customers
  const [orders, setOrders] = useState<CustomerOrder[]>([]);
  const [activeOrder, setActiveOrder] = useState<CustomerOrder | null>(null);
  const [isTrackingOpen, setIsTrackingOpen] = useState(false);
  const [isMounted, setIsMounted] = useState(false);
  const [ownerSignature, setOwnerSignatureState] = useState<string | null>('/signature.png');

  const SIGNATURE_STORAGE_KEY = 'mc_admin_owner_signature_v1';

  const normalizeCloudOrders = useCallback((cloudOrders: any[]): CustomerOrder[] => {
    const stepsSequence: OrderProgressStep[] = ['placed', 'quarantine', 'packed', 'dispatched', 'delivered'];

    return cloudOrders.map((o: any) => {
      const currentStepIdx = stepsSequence.indexOf(o.currentStep || 'placed');

      const mappedItems = Array.isArray(o.items)
        ? o.items.map((it: any) => {
            const isPor = Boolean(
              it.priceOnRequest ||
              it.product?.priceOnRequest ||
              it.price === 0 ||
              it.product?.price === 0
            );
            const unitPrice = typeof it.agreedUnitPrice === 'number' && it.agreedUnitPrice > 0
              ? it.agreedUnitPrice
              : (it.price ?? it.product?.price ?? 0);

            return {
              parentProductId: it.parentProductId || it.product?.parentProductId,
              variantId: it.variantId || it.product?.variantId,
              variantName: it.variantName || it.product?.variantName,
              sku: it.sku || it.product?.sku,
              product: it.product
                ? {
                    ...it.product,
                    sku: it.sku || it.product.sku,
                  }
                : {
                    id: it.id,
                    sku: it.sku,
                    name: it.name,
                    price: unitPrice,
                    category: it.category || 'marine-life',
                    categoryLabel: it.category || 'Marine Life',
                    stockCount: 10,
                    inStock: true,
                    images: it.image ? [it.image] : [],
                    shortDesc: '',
                    description: '',
                    priceOnRequest: isPor,
                  },
              quantity: it.quantity || 1,
              priceOnRequest: isPor,
              agreedUnitPrice: it.agreedUnitPrice,
              pricingStatus: it.pricingStatus || (isPor ? (it.agreedUnitPrice > 0 ? 'AGREED' : 'PENDING_POR') : 'STANDARD'),
              pricedAt: it.pricedAt,
              pricedBy: it.pricedBy,
              originalPriceStatus: it.originalPriceStatus,
              warranty: it.warranty,
            };
          })
        : [];

      // Determine unresolved POR state
      const hasUnresolvedPorItems = o.hasUnresolvedPorItems !== undefined
        ? Boolean(o.hasUnresolvedPorItems)
        : mappedItems.some((it: any) => it.priceOnRequest && (!it.agreedUnitPrice || it.agreedUnitPrice <= 0));

      // Build real statusHistory from o.history if present
      const statusHistory: StatusUpdateLog[] = stepsSequence.map((step, idx) => {
        const meta = TRACKING_STEPS_META[step] || { label: step, description: '' };
        const historyEntry = Array.isArray(o.history) ? o.history.find((h: any) => h.step === step) : null;
        const isDone = idx <= currentStepIdx;
        return {
          status: step,
          title: meta.label,
          description: historyEntry?.note || meta.description,
          timestamp: historyEntry?.timestamp || (isDone ? (o.createdAt || 'Logged') : 'Pending'),
          completed: isDone,
        };
      });

      return {
        ...o,
        subtotal: o.subtotal ?? o.totalAmount,
        items: mappedItems,
        hasUnresolvedPorItems,
        statusHistory,
      };
    });
  }, []);

  const syncOrdersFromCloud = useCallback(async () => {
    try {
      const res = await fetch('/api/orders', { credentials: 'include' });
      // Non-admin storefront visitors receive 401 (bulk orders are protected); retain local customer orders
      if (!res.ok) {
        return;
      }
      const data = await res.json();
      if (data.success && Array.isArray(data.data)) {
        const normalized = normalizeCloudOrders(data.data);
        setOrders(normalized);
        setActiveOrder((prev) => prev || normalized[0] || null);
        if (typeof window !== 'undefined') {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(normalized));
        }
      }
    } catch (e) {
      if (process.env.NODE_ENV === 'development') {
        console.warn('Could not sync orders from cloud, using local cache:', e);
      }
    }
  }, [normalizeCloudOrders]);

  useEffect(() => {
    setIsMounted(true);
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          setOrders(parsed);
          setActiveOrder(parsed[0]);
        }
      }
      const savedSig = localStorage.getItem(SIGNATURE_STORAGE_KEY);
      if (savedSig) {
        setOwnerSignatureState(savedSig);
      }
    } catch {
      // ignore
    }

    // Initial sync from MongoDB Atlas
    syncOrdersFromCloud();

    // Refresh when window or tab gains focus (with 15s throttle)
    let lastFocusSync = Date.now();
    const handleFocus = () => {
      const now = Date.now();
      if (now - lastFocusSync > 15000) {
        lastFocusSync = now;
        syncOrdersFromCloud();
      }
    };
    window.addEventListener('focus', handleFocus);

    // Fetch cloud owner signature
    fetch('/api/settings?key=ownerSignature')
      .then((res) => res.json())
      .then((data) => {
        if (data.success && data.data) {
          setOwnerSignatureState(data.data);
          localStorage.setItem(SIGNATURE_STORAGE_KEY, data.data);
        }
      })
      .catch((e) => {
        if (process.env.NODE_ENV === 'development') console.warn('Could not sync signature from cloud:', e);
      });

    return () => {
      window.removeEventListener('focus', handleFocus);
    };
  }, [syncOrdersFromCloud]);

  const setOwnerSignature = (url: string | null) => {
    setOwnerSignatureState(url);
    try {
      if (url) {
        localStorage.setItem(SIGNATURE_STORAGE_KEY, url);
      } else {
        localStorage.removeItem(SIGNATURE_STORAGE_KEY);
      }
    } catch {
      // ignore
    }

    // Persist to MongoDB settings collection
    fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: 'ownerSignature', value: url }),
    }).catch((err) => console.warn('Cloud signature save error:', err));
  };

  useEffect(() => {
    if (isMounted) {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(orders));
      } catch {
        // ignore
      }
    }
  }, [orders, isMounted]);

  const createOrder = async (
    orderData: Omit<CustomerOrder, 'id' | 'currentStep' | 'statusHistory' | 'createdAt'> & {
      idempotencyKey?: string;
    }
  ): Promise<{ success: boolean; data?: CustomerOrder; error?: string }> => {
    const now = new Date().toLocaleDateString('en-IN', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });

    const calculatedItemsTotal =
      orderData.items && orderData.items.length > 0
        ? orderData.items.reduce((sum, it) => sum + (it.product?.price || 0) * (it.quantity || 1), 0)
        : orderData.totalAmount;
    const subtotal = orderData.subtotal ?? (calculatedItemsTotal || orderData.totalAmount);

    try {
      // 1. Authoritative MongoDB order creation — persistence gate before storefront confirmation
      const res = await fetch('/api/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerName: orderData.customerName,
          phone: orderData.phone,
          address: orderData.address || 'Address pending verification',
          city: orderData.city,
          pincode: orderData.pincode,
          orderNotes: orderData.orderNotes,
          couponCode: orderData.couponCode,
          subtotal,
          totalAmount: orderData.totalAmount,
          idempotencyKey: orderData.idempotencyKey,
          createdAt: now,
          items: orderData.items.map((it) => ({
            id: it.product.id,
            parentProductId: it.parentProductId,
            variantId: it.variantId,
            variantName: it.variantName,
            sku: it.sku || it.product.sku,
            name: it.product.name,
            price: it.product.price,
            quantity: it.quantity,
            image: it.product.images?.[0] || '',
            category: it.product.category,
          })),
          history: [
            {
              step: 'placed',
              timestamp: now,
              note: 'Order confirmed and registered via storefront',
            },
          ],
        }),
      });

      const data = await res.json().catch(() => ({}));

      if (!res.ok || !data.success || !data.data) {
        const errorMsg = data.error || `Failed to create order (HTTP ${res.status})`;
        console.error('[OrderContext] Cloud order create rejected:', errorMsg);
        return { success: false, error: errorMsg };
      }

      // 2. Server persistence confirmed. Normalize and update client state with authoritative record
      const serverOrder = data.data;
      const normalizedList = normalizeCloudOrders([serverOrder]);
      const normalizedOrder: CustomerOrder = normalizedList[0] || serverOrder;

      setOrders((prev) => {
        const exists = prev.some((o) => o.id === normalizedOrder.id);
        const nextList = exists
          ? prev.map((o) => (o.id === normalizedOrder.id ? normalizedOrder : o))
          : [normalizedOrder, ...prev];
        if (typeof window !== 'undefined') {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(nextList));
        }
        return nextList;
      });

      setActiveOrder(normalizedOrder);
      syncOrdersFromCloud();

      return { success: true, data: normalizedOrder };
    } catch (err: any) {
      console.error('[OrderContext] Network exception during order creation:', err);
      return {
        success: false,
        error: 'Unable to connect to order service. Please check your internet connection and retry.',
      };
    }
  };

  const updateOrderStatus = async (orderId: string, nextStep: OrderProgressStep, note?: string) => {
    const stepsSequence: OrderProgressStep[] = ['placed', 'quarantine', 'packed', 'dispatched', 'delivered'];
    const targetIdx = stepsSequence.indexOf(nextStep);

    setOrders((prev) =>
      prev.map((order) => {
        if (order.id !== orderId) return order;

        const updatedHistory = order.statusHistory.map((log) => {
          const logIdx = stepsSequence.indexOf(log.status);
          const isDone = logIdx <= targetIdx;
          return {
            ...log,
            completed: isDone,
            timestamp: isDone && log.timestamp === 'Pending' ? 'Updated today' : log.timestamp,
            description: log.status === nextStep && note ? note : log.description,
          };
        });

        const updated = {
          ...order,
          currentStep: nextStep,
          statusHistory: updatedHistory,
        };

        if (activeOrder?.id === orderId) {
          setActiveOrder(updated);
        }

        return updated;
      })
    );

    try {
      const res = await fetch('/api/orders', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ id: orderId, currentStep: nextStep, note }),
      });
      const data = await res.json();
      if (data.success && data.data) {
        const [normalized] = normalizeCloudOrders([data.data]);
        if (normalized) {
          setOrders((prev) => prev.map((o) => (o.id === orderId ? normalized : o)));
          if (activeOrder?.id === orderId) {
            setActiveOrder(normalized);
          }
        }
      }
    } catch (err) {
      if (process.env.NODE_ENV === 'development') console.warn('Cloud order step update error:', err);
    }
  };

  const setOrderPorPricing = async (
    orderId: string,
    items: Array<{ id: string; agreedUnitPrice: number }>,
    pricedBy?: string,
    expectedVersion?: number
  ): Promise<{ success: boolean; data?: CustomerOrder; error?: string }> => {
    try {
      const res = await fetch(`/api/admin/orders/${encodeURIComponent(orderId)}/por-pricing`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ items, pricedBy, expectedVersion }),
      });
      const resJson = await res.json();
      if (!res.ok || !resJson.success) {
        return { success: false, error: resJson.error || 'Failed to update POR pricing' };
      }
      const [normalized] = normalizeCloudOrders([resJson.data]);
      if (normalized) {
        setOrders((prev) => prev.map((o) => (o.id === orderId ? normalized : o)));
        if (activeOrder?.id === orderId) {
          setActiveOrder(normalized);
        }
        return { success: true, data: normalized };
      }
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message || 'Network error updating POR pricing' };
    }
  };

  const updateOrderTracking = (
    orderId: string,
    awbNumber: string,
    courierName: string,
    options?: { isShippedViaPartner?: boolean; estimatedDelivery?: string }
  ) => {
    const isPartner = options?.isShippedViaPartner ?? Boolean(awbNumber && !awbNumber.includes('PENDING'));
    setOrders((prev) =>
      prev.map((order) => {
        if (order.id !== orderId) return order;
        const updated = {
          ...order,
          awbNumber,
          courierName,
          isShippedViaPartner: isPartner,
          fulfillmentType: isPartner ? ('partner_shipment' as const) : ('direct_delivery' as const),
          ...(options?.estimatedDelivery ? { estimatedDelivery: options.estimatedDelivery } : {}),
        };
        if (activeOrder?.id === orderId) {
          setActiveOrder(updated);
        }
        return updated;
      })
    );

    fetch('/api/orders', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({
        id: orderId,
        awbNumber,
        courierName,
        isShippedViaPartner: isPartner,
        fulfillmentType: isPartner ? 'partner_shipment' : 'direct_delivery',
        ...(options?.estimatedDelivery ? { estimatedDelivery: options.estimatedDelivery } : {}),
      }),
    }).catch((err) => {
      if (process.env.NODE_ENV === 'development') console.warn('Cloud order tracking update error:', err);
    });
  };

  const approveOrder = (orderId: string, customInvoiceNum?: string) => {
    const targetOrder = orders.find((o) => o.id === orderId);
    if (!targetOrder) return;

    // Strict POR Protocol: Invoices and approvals are strictly prohibited while unresolved POR items exist
    if (targetOrder.hasUnresolvedPorItems) {
      if (process.env.NODE_ENV === 'development') {
        console.warn(`[Marine Protocol] Order #${orderId} cannot be approved prior to resolving POR pricing.`);
      }
      return;
    }

    const now = new Date().toLocaleDateString('en-IN', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });

    const invNum = customInvoiceNum || targetOrder?.invoiceNumber || `INV-${orderId}`;

    setOrders((prev) =>
      prev.map((order) => {
        if (order.id !== orderId) return order;
        const updated = {
          ...order,
          isApproved: true,
          approvedAt: now,
          invoiceNumber: invNum,
        };
        if (activeOrder?.id === orderId) {
          setActiveOrder(updated);
        }
        return updated;
      })
    );

    fetch('/api/orders', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({
        id: orderId,
        isApproved: true,
        approvedAt: now,
        invoiceNumber: invNum,
      }),
    }).catch((err) => {
      if (process.env.NODE_ENV === 'development') console.warn('Cloud order approval error:', err);
    });
  };

  const deleteOrder = (orderId: string) => {
    setOrders((prev) => prev.filter((o) => o.id !== orderId));
    if (activeOrder?.id === orderId) {
      setActiveOrder(null);
    }
    // Permanently remove from MongoDB so it doesn't return on next sync
    fetch(`/api/orders?id=${encodeURIComponent(orderId)}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
    }).catch((err) => {
      if (process.env.NODE_ENV === 'development') console.warn('Cloud order delete error:', err);
    });
  };

  const findOrder = (query: string): CustomerOrder | undefined => {
    const cleanQuery = query.trim().toLowerCase();
    return orders.find(
      (o) =>
        o.id.toLowerCase() === cleanQuery ||
        o.phone.includes(cleanQuery) ||
        (o.awbNumber && o.awbNumber.toLowerCase().includes(cleanQuery))
    );
  };

  return (
    <OrderContext.Provider
      value={{
        orders,
        activeOrder,
        setActiveOrder,
        isTrackingOpen,
        setIsTrackingOpen,
        createOrder,
        updateOrderStatus,
        updateOrderTracking,
        setOrderPorPricing,
        approveOrder,
        deleteOrder,
        findOrder,
        refreshOrders: syncOrdersFromCloud,
        ownerSignature,
        setOwnerSignature,
      }}
    >
      {children}
    </OrderContext.Provider>
  );
}

export function useOrder() {
  const context = useContext(OrderContext);
  if (!context) {
    throw new Error('useOrder must be used within an OrderProvider');
  }
  return context;
}
