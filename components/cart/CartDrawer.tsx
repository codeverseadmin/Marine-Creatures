'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import Link from 'next/link';
import { useCart } from '@/lib/context/CartContext';
import { useOrder } from '@/lib/context/OrderContext';
import { SITE_CONFIG } from '@/lib/config';
import { ProductThumbnail } from '@/components/ui/ProductThumbnail';

type CheckoutStep = 'cart' | 'details' | 'success';

export function CartDrawer() {
  const {
    cart,
    isCartOpen,
    setIsCartOpen,
    removeFromCart,
    updateQuantity,
    clearCart,
    cartCount,
    cartTotal,
  } = useCart();
  const { createOrder, setIsTrackingOpen } = useOrder();

  const [step, setStep] = useState<CheckoutStep>('cart');
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [customerAddress, setCustomerAddress] = useState('');
  const [customerCity, setCustomerCity] = useState('');
  const [customerPincode, setCustomerPincode] = useState('');
  const [orderNotes, setOrderNotes] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [placedOrderId, setPlacedOrderId] = useState<string | null>(null);
  const [animating, setAnimating] = useState(false);
  const [isSubmittingOrder, setIsSubmittingOrder] = useState(false);
  const [lastWhatsAppUrl, setLastWhatsAppUrl] = useState<string | null>(null);
  const [couponWarning, setCouponWarning] = useState<string | null>(null);

  // Promotional Coupon State
  const [couponInput, setCouponInput] = useState('');
  const [appliedCoupon, setAppliedCoupon] = useState<any>(null);
  const [couponLoading, setCouponLoading] = useState(false);
  const [couponError, setCouponError] = useState<string | null>(null);
  const [couponSuccess, setCouponSuccess] = useState<string | null>(null);

  // First-Time Customer Coupon Restriction Modal State
  const [isFirstOrderModalOpen, setIsFirstOrderModalOpen] = useState(false);
  const [ineligibleCouponCode, setIneligibleCouponCode] = useState<string | null>(null);
  const [isVerifyingEligibility, setIsVerifyingEligibility] = useState(false);
  const [verificationError, setVerificationError] = useState<string | null>(null);

  const activeRequestSeqRef = useRef<number>(0);
  const activeAbortCtrlRef = useRef<AbortController | null>(null);

  const finalPayableTotal = appliedCoupon
    ? Math.max(0, cartTotal - (appliedCoupon.discountAmount || 0))
    : cartTotal;

  const handleApplyCoupon = async (overrideCode?: string) => {
    const code = (overrideCode || couponInput).trim();
    if (!code) {
      setCouponError('Please enter a coupon code');
      return;
    }

    if (cart.length === 0) {
      setCouponError('Your cart is empty');
      return;
    }

    setCouponLoading(true);
    setCouponError(null);
    setCouponSuccess(null);
    setVerificationError(null);

    try {
      const cleanPhone = customerPhone.replace(/\D/g, '') || undefined;
      const res = await fetch('/api/promotions/validate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code,
          items: cart.map((i) => ({
            id: i.product.id,
            name: i.product.name,
            price: i.product.price,
            quantity: i.quantity,
            category: i.product.category,
            priceOnRequest: i.product.priceOnRequest,
          })),
          customerPhone: cleanPhone,
        }),
      });

      const data = await res.json();
      if (data.valid && data.coupon) {
        setAppliedCoupon({
          ...data.coupon,
          validatedForPhone: cleanPhone && cleanPhone.length >= 10 ? cleanPhone : undefined,
        });
        setCouponSuccess(`Coupon ${data.coupon.code} applied (-₹${data.coupon.discountAmount.toLocaleString('en-IN')})`);
        setCouponError(null);
        setIneligibleCouponCode(null);
      } else {
        setAppliedCoupon(null);
        const isFirstOrderIneligible =
          data.reason === 'first_order_ineligible' ||
          data.customerEligibility === 'first_order' ||
          Boolean(data.error?.toLowerCase().includes('first order'));

        if (isFirstOrderIneligible && cleanPhone && cleanPhone.length >= 10) {
          setIneligibleCouponCode(code);
          setIsFirstOrderModalOpen(true);
          setCouponError(null);
        } else {
          setCouponError(data.error || 'Invalid or ineligible coupon code.');
        }
      }
    } catch {
      setCouponError('Unable to validate coupon. Please check connection and retry.');
    } finally {
      setCouponLoading(false);
    }
  };

  const handleRemoveCoupon = () => {
    setAppliedCoupon(null);
    setCouponInput('');
    setCouponError(null);
    setCouponSuccess(null);
    setCouponWarning(null);
    setVerificationError(null);
    setIneligibleCouponCode(null);
  };

  const handleDismissFirstOrderModal = () => {
    setIsFirstOrderModalOpen(false);
    setIneligibleCouponCode(null);
    handleRemoveCoupon();
  };

  const handleGoBackToCartFromModal = () => {
    setIsFirstOrderModalOpen(false);
    setIneligibleCouponCode(null);
    handleRemoveCoupon();
    goToStep('cart');
  };

  // Authoritative server-side verification of coupon eligibility against order history
  const triggerEligibilityVerification = useCallback(
    async (phoneToVerify: string) => {
      const cleanPhone = phoneToVerify.replace(/\D/g, '').slice(0, 10);
      if (cleanPhone.length < 10 || !appliedCoupon) {
        setIsVerifyingEligibility(false);
        setVerificationError(null);
        return;
      }

      // Cancel any active in-flight verification request
      if (activeAbortCtrlRef.current) {
        activeAbortCtrlRef.current.abort();
      }

      const controller = new AbortController();
      activeAbortCtrlRef.current = controller;
      activeRequestSeqRef.current += 1;
      const currentSeq = activeRequestSeqRef.current;

      setIsVerifyingEligibility(true);
      setVerificationError(null);

      try {
        const res = await fetch('/api/promotions/validate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            code: appliedCoupon.code,
            items: cart.map((i) => ({
              id: i.product.id,
              name: i.product.name,
              price: i.product.price,
              quantity: i.quantity,
              category: i.product.category,
              priceOnRequest: i.product.priceOnRequest,
            })),
            customerPhone: cleanPhone,
          }),
        });

        const data = await res.json();

        // Stale response check: discard if newer request was initiated
        if (currentSeq !== activeRequestSeqRef.current) {
          return;
        }

        setIsVerifyingEligibility(false);

        if (res.ok && data.valid && data.coupon) {
          // Authoritative acceptance
          setAppliedCoupon({
            ...data.coupon,
            validatedForPhone: cleanPhone,
          });
          setCouponSuccess(`Coupon ${data.coupon.code} applied (-₹${data.coupon.discountAmount.toLocaleString('en-IN')})`);
          setCouponError(null);
          setCouponWarning(null);
          setVerificationError(null);
        } else {
          // Check for first-order restriction
          const isFirstOrderIneligible =
            data.reason === 'first_order_ineligible' ||
            data.customerEligibility === 'first_order' ||
            appliedCoupon.customerEligibility === 'first_order' ||
            Boolean(data.error?.toLowerCase().includes('first order'));

          if (isFirstOrderIneligible && (data.reason === 'first_order_ineligible' || data.error?.toLowerCase().includes('first order'))) {
            // Ineligible returning customer: immediately mark ineligible, detach discount & open restriction modal
            const rejectedCode = appliedCoupon.code;
            setIneligibleCouponCode(rejectedCode);
            setAppliedCoupon(null);
            setCouponSuccess(null);
            setCouponError(null);
            setCouponWarning(null);
            setVerificationError(null);
            setIsFirstOrderModalOpen(true);
          } else {
            // Regular/other coupon rule rejection
            setAppliedCoupon(null);
            setCouponSuccess(null);
            setCouponWarning(data.error || 'This coupon could not be applied.');
          }
        }
      } catch (err: any) {
        if (err.name === 'AbortError') {
          return;
        }
        if (currentSeq !== activeRequestSeqRef.current) {
          return;
        }
        setIsVerifyingEligibility(false);
        // Error handling: do not falsely claim customer has already ordered
        setVerificationError('Unable to verify coupon eligibility due to a network connection error. Please retry verification.');
      }
    },
    [appliedCoupon, cart]
  );

  // Re-verify coupon eligibility whenever customer enters or changes phone number
  useEffect(() => {
    const cleanPhone = customerPhone.replace(/\D/g, '').slice(0, 10);
    if (!appliedCoupon) {
      setIsVerifyingEligibility(false);
      setVerificationError(null);
      return;
    }

    // Incomplete phone number (< 10 digits): no eligibility decision yet (Section 9 Test 8)
    if (cleanPhone.length < 10) {
      if (activeAbortCtrlRef.current) {
        activeAbortCtrlRef.current.abort();
      }
      setIsVerifyingEligibility(false);
      setVerificationError(null);
      return;
    }

    // Trigger verification if this coupon has not yet been validated for this exact phone
    if (appliedCoupon.validatedForPhone !== cleanPhone) {
      triggerEligibilityVerification(cleanPhone);
    }
  }, [customerPhone, appliedCoupon?.code, triggerEligibilityVerification]);

  // Keyboard accessibility: Escape key closes First-Order Eligibility Modal
  useEffect(() => {
    if (!isFirstOrderModalOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        handleDismissFirstOrderModal();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isFirstOrderModalOpen]);

  // Reset step and errors when drawer opens
  useEffect(() => {
    if (isCartOpen) {
      setStep('cart');
      setFormError(null);
      setCouponWarning(null);
      setVerificationError(null);
      setIsSubmittingOrder(false);
      setIsVerifyingEligibility(false);
      setIsFirstOrderModalOpen(false);
    }
  }, [isCartOpen]);

  // Body scroll lock, Lenis pause, and Escape key listener
  useEffect(() => {
    if (!isCartOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsCartOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);

    const originalOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const anyWindow = window as unknown as { __lenis?: { stop: () => void; start: () => void } };
    if (anyWindow.__lenis) {
      anyWindow.__lenis.stop();
    }

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = originalOverflow;
      if (anyWindow.__lenis) {
        anyWindow.__lenis.start();
      }
    };
  }, [isCartOpen, setIsCartOpen]);

  if (!isCartOpen) return null;

  const goToStep = (next: CheckoutStep) => {
    setAnimating(true);
    setTimeout(() => {
      setStep(next);
      setAnimating(false);
    }, 180);
  };

  const handleClose = () => {
    setIsCartOpen(false);
    setTimeout(() => setStep('cart'), 400);
  };

  const handleWhatsAppCheckout = async () => {
    if (isSubmittingOrder || isVerifyingEligibility) return;
    if (cart.length === 0) return;

    if (!customerName.trim()) {
      setFormError('Please enter your full name');
      return;
    }

    const cleanPhone = customerPhone.replace(/\D/g, '');
    if (cleanPhone.length < 10) {
      setFormError('Please enter a valid 10-digit WhatsApp phone number');
      return;
    }

    if (!customerAddress.trim()) {
      setFormError('Please enter your delivery street / house address');
      return;
    }

    if (!customerCity.trim() || !customerPincode.trim()) {
      setFormError('Please enter your city and 6-digit postal code');
      return;
    }

    // Guard: Prevent proceeding with unverified or mismatched first-order coupon
    if (appliedCoupon?.customerEligibility === 'first_order') {
      if (verificationError) {
        setFormError('Please verify your first-order coupon eligibility or remove the coupon to proceed.');
        return;
      }
      if (appliedCoupon.validatedForPhone !== cleanPhone) {
        setFormError('Verifying coupon eligibility for this phone number. Please wait...');
        await triggerEligibilityVerification(cleanPhone);
        return;
      }
    }

    setFormError(null);
    setIsSubmittingOrder(true);

    try {
      // Deterministic idempotency key per checkout attempt to prevent duplicates
      const idempotencyKey = `chk_${cleanPhone}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

      const result = await createOrder({
        customerName: customerName.trim(),
        phone: cleanPhone,
        address: customerAddress.trim(),
        city: customerCity.trim(),
        pincode: customerPincode.trim(),
        orderNotes: orderNotes.trim() || undefined,
        items: cart.map((i) => ({
          product: i.product,
          quantity: i.quantity,
          parentProductId: i.parentProductId,
          variantId: i.variantId,
          variantName: i.variantName,
          sku: i.sku || i.product.sku,
        })),
        subtotal: cartTotal,
        totalAmount: finalPayableTotal,
        couponCode: appliedCoupon?.code,
        idempotencyKey,
        estimatedDelivery: 'Tomorrow via Priority Air Cargo',
      });

      if (!result.success || !result.data) {
        setIsSubmittingOrder(false);
        const errMessage = result.error || 'Failed to place order. Please review your details and try again.';
        if (errMessage.toLowerCase().includes('first order')) {
          const rejectedCode = appliedCoupon?.code || 'COUPON';
          setIneligibleCouponCode(rejectedCode);
          setAppliedCoupon(null);
          setIsFirstOrderModalOpen(true);
        } else {
          setFormError(errMessage);
        }
        return;
      }

      const authoritativeOrder = result.data;
      const orderId = authoritativeOrder.id;
      const verifiedTotal = authoritativeOrder.totalAmount;

      const itemsSummary = cart
        .map(
          ({ product, quantity, sku }) =>
            `• ${product.name}${(sku || product.sku) ? ` [${sku || product.sku}]` : ''} (Qty: ${quantity}) - ${
              product.price > 0 && !product.priceOnRequest
                ? `₹${(product.price * quantity).toLocaleString('en-IN')}`
                : 'Price on Request'
            }`
        )
        .join('\n');

      const couponSnapshot = authoritativeOrder.coupon || appliedCoupon;
      const totalStr =
        verifiedTotal > 0
          ? `₹${verifiedTotal.toLocaleString('en-IN')}${
              couponSnapshot?.discountAmount
                ? ` (Saved ₹${couponSnapshot.discountAmount} with ${couponSnapshot.code})`
                : ''
            }`
          : 'Price on Request (Quarantine/Specimen Confirmation)';

      const couponLine = couponSnapshot?.discountAmount
        ? `\n• *Promotional Coupon:* ${couponSnapshot.code} (-₹${couponSnapshot.discountAmount.toLocaleString('en-IN')})`
        : '';

      const message = `🌊 *NEW ORDER / INQUIRY — MARINE CREATURES* 🌊\n*Order ID:* #${orderId}\n\n👤 *CUSTOMER DETAILS:*\n• *Name:* ${customerName.trim()}\n• *Phone:* +91 ${cleanPhone}\n• *Delivery Address:* ${customerAddress.trim()}\n• *City & Pincode:* ${customerCity.trim()} (${customerPincode.trim()})${orderNotes.trim() ? `\n• *Special Notes:* ${orderNotes.trim()}` : ''}\n\n📦 *ORDERED SPECIMENS & ITEMS:*\n${itemsSummary}${couponLine}\n\n*Total Value:* ${totalStr}\n*Thermal Pod Packaging:* Insulated Climate Pod`;

      const encoded = encodeURIComponent(message);
      const whatsappUrl = `https://wa.me/${SITE_CONFIG.whatsapp.replace(/\D/g, '')}?text=${encoded}`;
      setLastWhatsAppUrl(whatsappUrl);

      // Attempt immediate popup
      try {
        window.open(whatsappUrl, '_blank');
      } catch {
        // Fallback provided in success step
      }

      setPlacedOrderId(orderId);
      clearCart();
      setIsSubmittingOrder(false);
      goToStep('success');
    } catch (err: any) {
      setIsSubmittingOrder(false);
      setFormError(err?.message || 'Unexpected checkout error. Please try again.');
    }
  };

  // ─── Shared Header ────────────────────────────────────────────────────────
  const renderHeader = (title: string, showBack: boolean) => (
    <div className="p-5 sm:p-6 border-b border-[rgba(255,255,255,0.08)] flex items-center justify-between shrink-0">
      <div className="flex items-center gap-3">
        {showBack && (
          <button
            onClick={() => goToStep('cart')}
            className="w-9 h-9 rounded-full border border-[rgba(255,255,255,0.12)] bg-[rgba(255,255,255,0.04)] hover:border-cyan-400 active:scale-95 text-white flex items-center justify-center transition-all mr-1"
            aria-label="Back to cart"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="15 18 9 12 15 6" />
            </svg>
          </button>
        )}
        <div className="flex items-center gap-2.5">
          <span className="text-label text-[--color-accent] tracking-[0.2em]">{title}</span>
          {step === 'cart' && (
            <span className="px-2.5 py-0.5 text-xs rounded-full bg-[rgba(0,184,217,0.15)] text-[--color-accent] font-medium border border-[rgba(0,184,217,0.3)]">
              {cartCount} {cartCount === 1 ? 'item' : 'items'}
            </span>
          )}
          {step === 'details' && (
            <span className="px-2 py-0.5 text-[10px] rounded-full bg-emerald-500/15 text-emerald-400 font-medium border border-emerald-400/25">
              Step 2 of 2
            </span>
          )}
        </div>
      </div>

      <button
        onClick={handleClose}
        className="w-10 h-10 rounded-full border border-[rgba(255,255,255,0.12)] bg-[rgba(255,255,255,0.04)] hover:border-white active:scale-95 text-white flex items-center justify-center transition-all shrink-0"
        aria-label="Close shopping bag"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <line x1="18" y1="6" x2="6" y2="18" />
          <line x1="6" y1="6" x2="18" y2="18" />
        </svg>
      </button>
    </div>
  );

  // ─── Step Indicator ────────────────────────────────────────────────────────
  const renderStepIndicator = () => (
    <div className="flex items-center justify-center gap-2 px-6 py-2.5 border-b border-[rgba(255,255,255,0.06)] bg-[rgba(255,255,255,0.02)] shrink-0">
      {(['cart', 'details'] as const).map((s, i) => {
        const isActive = step === s || (step === 'success' && s === 'details');
        const isDone = (s === 'cart' && (step === 'details' || step === 'success'));
        return (
          <React.Fragment key={s}>
            <div className="flex items-center gap-1.5">
              <div className={`w-5 h-5 rounded-full flex items-center justify-center text-[9px] font-bold transition-all ${
                isDone
                  ? 'bg-emerald-500 text-white'
                  : isActive
                  ? 'bg-[--color-accent] text-[--color-primary]'
                  : 'bg-[rgba(255,255,255,0.08)] text-[--color-muted]'
              }`}>
                {isDone ? '✓' : i + 1}
              </div>
              <span className={`text-[10px] font-semibold uppercase tracking-wider ${
                isActive ? 'text-[--color-accent]' : isDone ? 'text-emerald-400' : 'text-[--color-muted]'
              }`}>
                {s === 'cart' ? 'Cart' : 'Details'}
              </span>
            </div>
            {i === 0 && (
              <div className={`flex-1 h-px max-w-8 transition-colors ${
                step === 'details' || step === 'success' ? 'bg-emerald-500' : 'bg-[rgba(255,255,255,0.1)]'
              }`} />
            )}
          </React.Fragment>
        );
      })}
    </div>
  );

  // ─── Step 1: Cart ─────────────────────────────────────────────────────────
  const renderCartStep = () => (
    <>
      {/* Free shipping banner */}
      <div className="px-5 sm:px-6 py-3 bg-[rgba(0,184,217,0.06)] border-b border-[rgba(0,184,217,0.15)] text-xs text-[--color-text] flex items-center gap-2 shrink-0">
        <span className="text-sm">⚡</span>
        <span className="leading-snug">
          {cartTotal > 0
            ? cartTotal >= 15000
              ? 'Unlocked: FREE Oxygenated Insulated Thermal Pod Shipping Across India!'
              : `Add ₹${(15000 - cartTotal).toLocaleString('en-IN')} more for FREE Climate-Controlled Shipping`
            : 'Climate-controlled insulated packaging & direct airport cargo available across India.'}
        </span>
      </div>

      {/* Cart Items — THE primary vertical scroll container */}
      <div
        className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-6 pb-6 sm:pb-8 space-y-4 overscroll-contain touch-momentum focus:outline-none"
        data-lenis-prevent="true"
        tabIndex={0}
        role="region"
        aria-label="Shopping bag items"
      >
        {cart.length === 0 ? (
          <div className="text-center py-16 px-4">
            <div className="w-16 h-16 rounded-full bg-[rgba(255,255,255,0.03)] border border-[rgba(255,255,255,0.08)] flex items-center justify-center mx-auto mb-4 text-2xl">
              🛒
            </div>
            <h3 className="font-display text-xl text-[--color-text] font-light mb-2">
              Your bag is empty
            </h3>
            <p className="font-body text-xs text-[--color-muted] max-w-xs mx-auto mb-6 leading-relaxed">
              Explore our captive-bred marine life, NemoLight LED fixtures, and live rock hardscapes.
            </p>
            <Link
              href="/marketplace"
              onClick={handleClose}
              className="btn-primary inline-flex text-xs py-3 px-6 rounded-xl"
            >
              EXPLORE MARKETPLACE →
            </Link>
          </div>
        ) : (
          cart.map(({ product, quantity, parentProductId, variantId, variantName, sku }) => {
            const baseHref = `/marketplace/${parentProductId || product.id.split('__')[0]}${variantId ? `?variant=${encodeURIComponent(variantId)}` : ''}`;
            const displaySku = sku || product.sku;
            return (
            <div
              key={product.id}
              className="flex gap-3.5 p-3 rounded-xl border border-[rgba(255,255,255,0.08)] bg-[rgba(7,21,28,0.6)] backdrop-blur-sm"
            >
              <ProductThumbnail
                product={product}
                sizeClassName="w-20 h-20 sm:w-22 sm:h-22 rounded-lg shrink-0"
              />
              <div className="flex-1 flex flex-col justify-between min-w-0">
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <Link
                      href={baseHref}
                      onClick={handleClose}
                      className="font-body text-xs font-medium text-[--color-text] hover:text-[--color-accent] transition-colors truncate block"
                    >
                      {product.name}
                    </Link>
                    <button
                      onClick={() => removeFromCart(product.id)}
                      className="w-7 h-7 -mr-1 -mt-1 flex items-center justify-center text-xs text-[--color-muted] hover:text-red-400 active:scale-95 transition-colors"
                      aria-label={`Remove ${product.name} from bag`}
                    >
                      ✕
                    </button>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 mt-0.5">
                    <span className="text-[10px] text-[--color-muted]">
                      {product.categoryLabel}
                    </span>
                    {variantName && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/25 font-medium">
                        {variantName}
                      </span>
                    )}
                    {displaySku && (
                      <span className="text-[10px] font-mono text-slate-400">
                        SKU: {displaySku}
                      </span>
                    )}
                  </div>
                </div>
                <div className="flex items-center justify-between mt-2.5">
                  <div className="flex items-center border border-[rgba(255,255,255,0.15)] bg-[rgba(255,255,255,0.03)] rounded-lg overflow-hidden">
                    <button
                      onClick={() => updateQuantity(product.id, quantity - 1)}
                      className="w-8 h-8 flex items-center justify-center text-sm text-[--color-muted] hover:text-white active:bg-white/10 transition-colors"
                      aria-label="Decrease quantity"
                    >
                      −
                    </button>
                    <span className="w-8 text-center text-xs font-semibold text-[--color-text]">
                      {quantity}
                    </span>
                    <button
                      onClick={() => updateQuantity(product.id, quantity + 1)}
                      className="w-8 h-8 flex items-center justify-center text-sm text-[--color-muted] hover:text-white active:bg-white/10 transition-colors"
                      aria-label="Increase quantity"
                    >
                      +
                    </button>
                  </div>
                  <span className="font-body text-xs font-bold text-[--color-accent]">
                    {product.price > 0 && !product.priceOnRequest
                      ? `₹${(product.price * quantity).toLocaleString('en-IN')}`
                      : 'Price on Request'}
                  </span>
                </div>
              </div>
            </div>
          );
          })
        )}
      </div>

      {/* Footer — Non-scrolling sticky action region */}
      {cart.length > 0 && (
        <div className="p-5 sm:p-6 border-t border-[rgba(255,255,255,0.08)] bg-[rgba(2,7,11,0.95)] space-y-3 shrink-0 pb-safe">
          {/* Coupon Code Input / Applied Badge */}
          <div className="pb-2 border-b border-[rgba(255,255,255,0.06)]">
            {!appliedCoupon ? (
              <div className="space-y-1.5">
                <div className="flex gap-2">
                  <input
                    type="text"
                    placeholder="PROMO CODE"
                    value={couponInput}
                    onChange={(e) => {
                      setCouponInput(e.target.value.toUpperCase());
                      if (couponError) setCouponError(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleApplyCoupon();
                      }
                    }}
                    className="flex-1 h-9 px-3 rounded-xl bg-black/60 border border-white/10 text-xs font-mono tracking-wider text-white placeholder:text-slate-500 uppercase focus:outline-none focus:border-cyan-400"
                  />
                  <button
                    type="button"
                    onClick={() => handleApplyCoupon()}
                    disabled={couponLoading || !couponInput.trim()}
                    className="h-9 px-3.5 rounded-xl bg-cyan-400 hover:bg-cyan-300 disabled:opacity-40 text-slate-950 font-bold text-xs uppercase tracking-wider transition-all flex items-center justify-center shrink-0 shadow-sm active:scale-95"
                  >
                    {couponLoading ? (
                      <span className="w-3.5 h-3.5 border-2 border-slate-900 border-t-transparent rounded-full animate-spin" />
                    ) : (
                      'APPLY'
                    )}
                  </button>
                </div>
                {couponError && (
                  <p className="text-[11px] text-red-400 flex items-center gap-1 pt-0.5">
                    <span>⚠️</span>
                    <span>{couponError}</span>
                  </p>
                )}
              </div>
            ) : (
              <div className="flex items-center justify-between p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-xs">
                <div className="flex items-center gap-2">
                  <span className="text-sm">🏷️</span>
                  <div>
                    <span className="font-mono font-bold text-emerald-300">{appliedCoupon.code}</span>
                    <span className="text-[11px] text-emerald-400 font-semibold ml-2">
                      -₹{appliedCoupon.discountAmount.toLocaleString('en-IN')}
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleRemoveCoupon}
                  className="text-[11px] text-slate-400 hover:text-red-300 font-semibold transition-colors"
                >
                  ✕ Remove
                </button>
              </div>
            )}
          </div>

          <div className="flex items-center justify-between">
            <span className="text-[--color-muted] text-xs font-light">
              {cartTotal > 0 ? 'Specimen Subtotal' : 'Pricing'}
            </span>
            <span className="font-mono text-sm text-[--color-text]">
              {cartTotal > 0 ? `₹${cartTotal.toLocaleString('en-IN')}` : 'Price on Request'}
            </span>
          </div>

          {appliedCoupon && appliedCoupon.discountAmount > 0 && (
            <div className="flex items-center justify-between text-xs text-emerald-400">
              <span className="font-medium">Coupon Savings ({appliedCoupon.code})</span>
              <span className="font-mono font-semibold">-₹{appliedCoupon.discountAmount.toLocaleString('en-IN')}</span>
            </div>
          )}

          <div className="flex items-center justify-between pt-1 border-t border-[rgba(255,255,255,0.06)]">
            <span className="text-white text-sm font-semibold">Total Payable</span>
            <span className="font-display text-2xl text-cyan-300 font-bold">
              {finalPayableTotal > 0 ? `₹${finalPayableTotal.toLocaleString('en-IN')}` : 'Price on Request'}
            </span>
          </div>

          <div className="flex items-center justify-between text-xs text-[--color-muted] pb-1">
            <span>Shipping &amp; Live Guarantee</span>
            <span className="text-[--color-accent] font-medium">Included at Dispatch</span>
          </div>

          <button
            onClick={() => goToStep('details')}
            className="btn-primary w-full justify-center text-xs py-3.5 px-4 rounded-xl flex items-center gap-2 shadow-xl active:scale-[0.98] transition-transform font-bold tracking-wider uppercase"
          >
            <span>PROCEED TO CHECKOUT</span>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="9 18 15 12 9 6" />
            </svg>
          </button>

          <div className="flex items-center justify-between gap-2 pt-1">
            <Link
              href="/services"
              onClick={handleClose}
              className="text-[11px] text-slate-400 hover:text-cyan-300 transition-colors"
            >
              + Add Installation Setup
            </Link>
            <button
              type="button"
              onClick={() => {
                handleClose();
                setIsTrackingOpen(true);
              }}
              className="text-[11px] text-cyan-400 hover:text-cyan-300 font-semibold flex items-center gap-1"
            >
              <span>📦</span>
              <span>Track Active Order</span>
            </button>
          </div>

          <p className="text-[10px] text-[--color-muted] text-center opacity-70 leading-tight">
            🔒 Verified Quarantine Husbandry • Live arrival policy applies to express air cargo
          </p>
        </div>
      )}
    </>
  );

  // ─── Step 2: Customer Details ─────────────────────────────────────────────
  const renderDetailsStep = () => (
    <>
      {/* Primary vertical scroller for form */}
      <div
        className="flex-1 min-h-0 overflow-y-auto overscroll-contain touch-momentum focus:outline-none"
        data-lenis-prevent="true"
        tabIndex={0}
        role="region"
        aria-label="Delivery and checkout details"
      >
        <div className="p-5 sm:p-6 pb-6 sm:pb-8 space-y-4">

          {/* Order Summary Strip */}
          <div className="rounded-xl border border-[rgba(255,255,255,0.08)] bg-[rgba(7,21,28,0.7)] p-3.5 space-y-2">
            <div className="text-[10px] uppercase font-bold tracking-wider text-[--color-muted] mb-2">
              Order Summary ({cartCount} {cartCount === 1 ? 'item' : 'items'})
            </div>
            {cart.map(({ product, quantity, sku }) => (
              <div key={product.id} className="flex items-center justify-between gap-2">
                <span className="text-xs text-[--color-text] truncate">
                  {product.name}
                  {(sku || product.sku) && (
                    <span className="text-[10px] font-mono text-slate-400 ml-1">[{sku || product.sku}]</span>
                  )}
                  <span className="text-[--color-muted] ml-1">×{quantity}</span>
                </span>
                <span className="text-xs font-bold text-[--color-accent] shrink-0">
                  {product.price > 0 && !product.priceOnRequest
                    ? `₹${(product.price * quantity).toLocaleString('en-IN')}`
                    : 'Price on Request'}
                </span>
              </div>
            ))}
            {appliedCoupon && appliedCoupon.discountAmount > 0 ? (
              <div className="border-t border-[rgba(255,255,255,0.06)] pt-2 space-y-1">
                <div className="flex items-center justify-between text-xs text-[--color-muted]">
                  <span>Subtotal</span>
                  <span className="font-mono">₹{cartTotal.toLocaleString('en-IN')}</span>
                </div>
                <div className="flex items-center justify-between text-xs text-emerald-400 font-medium">
                  <span>Coupon Savings ({appliedCoupon.code})</span>
                  <span className="font-mono font-semibold">-₹{appliedCoupon.discountAmount.toLocaleString('en-IN')}</span>
                </div>
                <div className="flex items-center justify-between pt-1 border-t border-[rgba(255,255,255,0.06)]">
                  <span className="text-xs font-semibold text-white">Total Payable</span>
                  <span className="font-display text-lg text-cyan-300 font-bold">
                    ₹{finalPayableTotal.toLocaleString('en-IN')}
                  </span>
                </div>
              </div>
            ) : (
              <div className="border-t border-[rgba(255,255,255,0.06)] pt-2 flex items-center justify-between">
                <span className="text-xs text-[--color-muted]">Total</span>
                <span className="font-display text-lg text-[--color-text] font-semibold">
                  {cartTotal > 0 ? `₹${cartTotal.toLocaleString('en-IN')}` : 'Price on Request'}
                </span>
              </div>
            )}
          </div>

          {/* Form Section */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-[10px] uppercase font-bold tracking-wider text-cyan-400">
                Live Cargo Delivery Details
              </span>
              <span className="text-[10px] text-slate-400 font-medium">
                * Required for Invoice
              </span>
            </div>

            {verificationError && (
              <div className="p-3 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-300 text-xs flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span>⚠️</span>
                  <span>{verificationError}</span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => triggerEligibilityVerification(customerPhone)}
                    className="text-cyan-300 hover:text-white text-xs underline font-semibold"
                  >
                    Retry Verification
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setVerificationError(null);
                      handleRemoveCoupon();
                    }}
                    className="text-slate-400 hover:text-white text-xs underline"
                  >
                    Remove Coupon
                  </button>
                </div>
              </div>
            )}

            {couponWarning && (
              <div className="p-3 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-300 text-xs flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span>⚠️</span>
                  <span>{couponWarning}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setCouponWarning(null)}
                  className="text-amber-400 hover:text-white text-xs underline font-semibold shrink-0"
                >
                  Dismiss
                </button>
              </div>
            )}

            {formError && (
              <div className="p-3 rounded-xl bg-red-500/15 border border-red-500/30 text-red-300 text-xs flex flex-col gap-2">
                <div className="flex items-center gap-2">
                  <span>⚠️</span>
                  <span>{formError}</span>
                </div>
                {appliedCoupon && (
                  <button
                    type="button"
                    onClick={() => {
                      handleRemoveCoupon();
                      setFormError(null);
                    }}
                    className="self-start text-[11px] font-semibold text-white bg-red-500/30 hover:bg-red-500/50 px-2.5 py-1 rounded-lg border border-red-400/40 transition-colors"
                  >
                    Remove Ineligible Coupon &amp; Continue
                  </button>
                )}
              </div>
            )}

            {/* Name + Phone */}
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="text-[9px] uppercase font-semibold text-slate-400 block mb-1">
                  Full Name *
                </label>
                <input
                  type="text"
                  placeholder="e.g. Rahul Verma"
                  value={customerName}
                  onChange={(e) => {
                    setCustomerName(e.target.value);
                    if (formError) setFormError(null);
                  }}
                  className="w-full h-10 px-3 rounded-xl bg-black/60 border border-white/10 text-xs text-white placeholder:text-slate-600 focus:outline-none focus:border-cyan-400 transition-colors"
                />
              </div>
              <div>
                <label className="text-[9px] uppercase font-semibold text-slate-400 block mb-1">
                  WhatsApp Phone *
                </label>
                <input
                  type="tel"
                  placeholder="10-digit number"
                  maxLength={10}
                  value={customerPhone}
                  onChange={(e) => {
                    setCustomerPhone(e.target.value);
                    if (formError) setFormError(null);
                  }}
                  className="w-full h-10 px-3 rounded-xl bg-black/60 border border-white/10 text-xs text-white placeholder:text-slate-600 focus:outline-none focus:border-cyan-400 transition-colors font-mono"
                />
              </div>
            </div>

            {/* Address */}
            <div>
              <label className="text-[9px] uppercase font-semibold text-slate-400 block mb-1">
                Delivery Street Address *
              </label>
              <input
                type="text"
                placeholder="House/Flat No, Apartment, Landmark, Area"
                value={customerAddress}
                onChange={(e) => {
                  setCustomerAddress(e.target.value);
                  if (formError) setFormError(null);
                }}
                className="w-full h-10 px-3 rounded-xl bg-black/60 border border-white/10 text-xs text-white placeholder:text-slate-600 focus:outline-none focus:border-cyan-400 transition-colors"
              />
            </div>

            {/* City + Pincode */}
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="text-[9px] uppercase font-semibold text-slate-400 block mb-1">
                  City *
                </label>
                <input
                  type="text"
                  placeholder="e.g. Bengaluru"
                  value={customerCity}
                  onChange={(e) => {
                    setCustomerCity(e.target.value);
                    if (formError) setFormError(null);
                  }}
                  className="w-full h-10 px-3 rounded-xl bg-black/60 border border-white/10 text-xs text-white placeholder:text-slate-600 focus:outline-none focus:border-cyan-400 transition-colors"
                />
              </div>
              <div>
                <label className="text-[9px] uppercase font-semibold text-slate-400 block mb-1">
                  Pincode *
                </label>
                <input
                  type="text"
                  maxLength={6}
                  placeholder="e.g. 560038"
                  value={customerPincode}
                  onChange={(e) => {
                    setCustomerPincode(e.target.value);
                    if (formError) setFormError(null);
                  }}
                  className="w-full h-10 px-3 rounded-xl bg-black/60 border border-white/10 text-xs text-white placeholder:text-slate-600 focus:outline-none focus:border-cyan-400 transition-colors font-mono"
                />
              </div>
            </div>

            {/* Notes */}
            <div>
              <label className="text-[9px] uppercase font-semibold text-slate-400 block mb-1">
                Acclimation / Delivery Notes (Optional)
              </label>
              <input
                type="text"
                placeholder="Special handling, delivery instructions…"
                value={orderNotes}
                onChange={(e) => setOrderNotes(e.target.value)}
                className="w-full h-10 px-3 rounded-xl bg-black/40 border border-white/6 text-xs text-white placeholder:text-slate-600 focus:outline-none focus:border-cyan-400 transition-colors"
              />
            </div>
          </div>

          {/* WhatsApp info badge */}
          <div className="flex items-start gap-2.5 p-3 rounded-xl bg-emerald-500/8 border border-emerald-400/20">
            <span className="text-lg mt-0.5 shrink-0">💬</span>
            <div>
              <p className="text-[11px] font-semibold text-emerald-300 mb-0.5">
                Order sent to Suraj via WhatsApp
              </p>
              <p className="text-[10px] text-slate-400 leading-relaxed">
                After placing, WhatsApp will open instantly with your full order details sent to our admin for processing.
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* Sticky CTA Footer */}
      <div className="p-5 sm:p-6 border-t border-[rgba(255,255,255,0.08)] bg-[rgba(2,7,11,0.95)] shrink-0 pb-safe">
        <button
          onClick={handleWhatsAppCheckout}
          disabled={isSubmittingOrder || isVerifyingEligibility}
          className="btn-primary w-full justify-center text-xs py-4 px-4 rounded-xl flex items-center gap-2.5 shadow-xl active:scale-[0.98] transition-transform font-bold tracking-wider uppercase disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {isSubmittingOrder ? (
            <>
              <span className="w-4 h-4 border-2 border-white/20 border-t-white rounded-full animate-spin"></span>
              <span>CONFIRMING &amp; PERSISTING ORDER…</span>
            </>
          ) : isVerifyingEligibility ? (
            <>
              <span className="w-4 h-4 border-2 border-white/20 border-t-white rounded-full animate-spin"></span>
              <span>VERIFYING COUPON ELIGIBILITY…</span>
            </>
          ) : (
            <>
              <span className="text-base">💬</span>
              <span>PLACE ORDER &amp; OPEN WHATSAPP →</span>
            </>
          )}
        </button>
        <p className="text-[10px] text-[--color-muted] text-center opacity-60 leading-tight mt-3">
          🔒 Verified Quarantine Husbandry • Live arrival policy applies to express air cargo
        </p>
      </div>
    </>
  );

  // ─── Step 3: Success ──────────────────────────────────────────────────────
  const renderSuccessStep = () => (
    <div
      className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-6 sm:p-8 text-center flex flex-col items-center justify-center gap-5 focus:outline-none"
      data-lenis-prevent="true"
      tabIndex={0}
    >
      {/* Animated check */}
      <div className="relative">
        <div className="w-24 h-24 rounded-full bg-emerald-500/15 border-2 border-emerald-400/40 flex items-center justify-center">
          <span className="text-4xl">🐠</span>
        </div>
        <div className="absolute -bottom-1 -right-1 w-8 h-8 rounded-full bg-emerald-500 border-2 border-[rgba(2,7,11,1)] flex items-center justify-center">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
            <polyline points="20 6 9 17 4 12" />
          </svg>
        </div>
      </div>

      <div className="space-y-1.5">
        <h2 className="font-display text-2xl text-white font-light">Order Placed!</h2>
        {placedOrderId && (
          <p className="text-sm text-[--color-accent] font-mono font-semibold tracking-wider">
            #{placedOrderId}
          </p>
        )}
        <p className="text-xs text-[--color-muted] leading-relaxed max-w-xs">
          Your order details have been sent to Suraj on WhatsApp. He will confirm your order shortly.
        </p>
      </div>

      {/* WhatsApp status indicator */}
      <div className="flex items-center gap-2.5 px-4 py-3 rounded-xl bg-emerald-500/10 border border-emerald-400/25 w-full max-w-xs">
        <span className="relative shrink-0">
          <span className="animate-ping absolute inline-flex h-3 w-3 rounded-full bg-emerald-400 opacity-75 top-0 left-0"></span>
          <span className="relative inline-flex rounded-full h-3 w-3 bg-emerald-400"></span>
        </span>
        <span className="text-xs font-semibold text-emerald-300">WhatsApp opening now…</span>
      </div>

      <div className="flex flex-col gap-2.5 w-full max-w-xs">
        {lastWhatsAppUrl && (
          <a
            href={lastWhatsAppUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="w-full flex items-center justify-center gap-2 py-3 px-4 rounded-xl bg-[#25D366] hover:bg-[#20ba59] text-white font-bold text-xs uppercase tracking-wider transition-colors shadow-lg active:scale-95"
          >
            <span>💬</span>
            <span>Open in WhatsApp</span>
          </a>
        )}
        <button
          onClick={() => {
            setIsTrackingOpen(true);
            handleClose();
          }}
          className="btn-primary w-full justify-center text-xs py-3.5 px-4 rounded-xl flex items-center gap-2 font-bold tracking-wider uppercase"
        >
          <span>📦</span>
          <span>TRACK MY ORDER</span>
        </button>
        <button
          onClick={handleClose}
          className="text-xs text-[--color-muted] hover:text-white transition-colors py-2"
        >
          Continue Shopping
        </button>
      </div>
    </div>
  );

  // ─── Main Render ──────────────────────────────────────────────────────────
  return (
    <div
      className="fixed inset-0 z-[99990] overflow-hidden overscroll-none"
      aria-labelledby="cart-heading"
      role="dialog"
      aria-modal="true"
    >
      {/* Backdrop */}
      <div
        className="absolute inset-0 bg-black/75 backdrop-blur-md transition-opacity duration-300"
        onClick={handleClose}
      />

      <div className="fixed inset-y-0 right-0 max-w-full flex w-full sm:w-auto sm:pl-10 h-[100dvh] max-h-[100dvh]">
        <div className="w-full sm:w-screen max-w-md bg-[rgba(3,10,16,0.98)] border-l border-[rgba(255,255,255,0.08)] shadow-2xl flex flex-col backdrop-blur-2xl h-[100dvh] max-h-[100dvh] overflow-hidden">

          {/* Step: Success hides step indicator and has its own close */}
          {step === 'success' ? (
            <>
              <div className="p-5 sm:p-6 border-b border-[rgba(255,255,255,0.08)] flex items-center justify-between shrink-0">
                <span className="text-label text-emerald-400 tracking-[0.2em]">ORDER CONFIRMED</span>
                <button
                  onClick={handleClose}
                  className="w-10 h-10 rounded-full border border-[rgba(255,255,255,0.12)] bg-[rgba(255,255,255,0.04)] hover:border-white active:scale-95 text-white flex items-center justify-center transition-all"
                  aria-label="Close"
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <line x1="18" y1="6" x2="6" y2="18" />
                    <line x1="6" y1="6" x2="18" y2="18" />
                  </svg>
                </button>
              </div>
              {renderSuccessStep()}
            </>
          ) : (
            <>
              {renderHeader(
                step === 'cart' ? 'SHOPPING BAG' : 'DELIVERY DETAILS',
                step === 'details'
              )}
              {renderStepIndicator()}
              <div className={`flex flex-col flex-1 min-h-0 transition-opacity duration-180 ${animating ? 'opacity-0' : 'opacity-100'}`}>
                {step === 'cart' && renderCartStep()}
                {step === 'details' && renderDetailsStep()}
              </div>
            </>
          )}
        </div>
      </div>

      {/* First-Order Customer Coupon Restriction Modal */}
      {isFirstOrderModalOpen && (
        <div
          className="fixed inset-0 z-[100000] flex items-center justify-center p-4 sm:p-6 overflow-y-auto overscroll-contain animate-fadeIn"
          role="dialog"
          aria-modal="true"
          aria-labelledby="first-order-modal-title"
          aria-describedby="first-order-modal-desc"
        >
          {/* Backdrop with dark blur */}
          <div
            className="fixed inset-0 bg-black/85 backdrop-blur-md transition-opacity duration-300"
            onClick={handleDismissFirstOrderModal}
          />

          {/* Modal Container */}
          <div className="relative w-full max-w-md bg-[rgba(5,14,22,0.98)] border border-[rgba(0,184,217,0.3)] shadow-[0_20px_60px_rgba(0,0,0,0.8),0_0_40px_rgba(0,184,217,0.15)] rounded-2xl overflow-hidden p-6 sm:p-7 text-center z-10 animate-scaleUp">
            {/* Ambient cyan glow */}
            <div className="absolute -top-24 left-1/2 -translate-x-1/2 w-48 h-48 bg-cyan-500/15 rounded-full blur-3xl pointer-events-none" />

            {/* Close button */}
            <button
              onClick={handleDismissFirstOrderModal}
              className="absolute top-4 right-4 w-9 h-9 rounded-full border border-white/10 bg-white/5 hover:border-white/30 text-slate-400 hover:text-white flex items-center justify-center transition-all focus:outline-none focus:ring-2 focus:ring-cyan-400"
              aria-label="Close eligibility notice"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>

            {/* Badge / Icon */}
            <div className="mx-auto w-16 h-16 rounded-2xl bg-amber-500/15 border border-amber-400/30 flex items-center justify-center mb-5 text-2xl shadow-inner">
              <span>🏷️</span>
            </div>

            {/* Ineligible coupon pill */}
            {ineligibleCouponCode && (
              <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-500/10 border border-amber-500/25 text-amber-300 text-[11px] font-mono font-semibold tracking-wider uppercase mb-3">
                <span>Coupon:</span>
                <span className="font-bold text-amber-200">{ineligibleCouponCode}</span>
                <span className="text-[10px] text-amber-400/80">• First-Order Only</span>
              </div>
            )}

            {/* Title */}
            <h3
              id="first-order-modal-title"
              className="font-display text-xl sm:text-2xl text-white font-medium tracking-tight mb-3 leading-snug"
            >
              This Coupon Is Exclusively for First-Time Customers.
            </h3>

            {/* Body */}
            <div
              id="first-order-modal-desc"
              className="space-y-2.5 text-xs text-slate-300 leading-relaxed mb-6 px-1"
            >
              <p>
                Our records show that this phone number{' '}
                <span className="font-mono font-semibold text-cyan-300">
                  {customerPhone ? `(+91 ${customerPhone.replace(/\D/g, '')})` : ''}
                </span>{' '}
                has already placed an order with Marine Creatures.
              </p>
              <p className="text-slate-400">
                This promotional coupon cannot be applied to your order. You can remove the coupon and continue checkout at the regular price.
              </p>
            </div>

            {/* Action Buttons */}
            <div className="flex flex-col gap-2.5">
              <button
                type="button"
                onClick={handleDismissFirstOrderModal}
                className="btn-primary w-full justify-center text-xs py-3.5 px-4 rounded-xl flex items-center gap-2 font-bold tracking-wider uppercase shadow-lg active:scale-[0.98] transition-transform focus:outline-none focus:ring-2 focus:ring-cyan-400"
              >
                <span>Remove Coupon &amp; Continue</span>
                <span>→</span>
              </button>

              <button
                type="button"
                onClick={handleGoBackToCartFromModal}
                className="w-full justify-center text-xs py-3 px-4 rounded-xl border border-white/12 bg-white/4 hover:bg-white/8 hover:border-white/25 text-slate-300 hover:text-white font-semibold tracking-wider transition-colors focus:outline-none focus:ring-2 focus:ring-cyan-400"
              >
                Go Back to Cart
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

