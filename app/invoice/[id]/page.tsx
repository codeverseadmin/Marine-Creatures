'use client';

import React, { use, useState } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { useOrder } from '@/lib/context/OrderContext';
import { SITE_CONFIG } from '@/lib/config';
import { useInvoicePdfShare } from '@/lib/hooks/useInvoicePdfShare';
import { formatExecutiveDate } from '@/lib/invoice-pdf-template';
import { isPartnerShipmentOrder } from '@/lib/fulfillment-utils';
import {
  DEFAULT_BUSINESS_UPI_ID,
  DEFAULT_PAYEE_NAME,
  calculateOutstandingBalance,
  buildUpiUri,
  generateUpiQrDataUrl,
} from '@/lib/services/upi-qr-common';

interface InvoicePageProps {
  params: Promise<{ id: string }>;
}

export default function InvoicePage({ params }: InvoicePageProps) {
  const resolvedParams = use(params);
  const rawId = resolvedParams.id;
  const orderId = rawId.startsWith('MC-') ? rawId : `MC-${rawId}`;

  const { orders, ownerSignature } = useOrder();
  const [copied, setCopied] = useState(false);
  // Cryptographic Token Verification Gate — strictly protects customer PII & tax records
  const [authorized, setAuthorized] = useState(false);
  const [tokenInput, setTokenInput] = useState('');
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [verifyAttempts, setVerifyAttempts] = useState(0);

  // Price on Request Settlement Gating State
  const [isPorPending, setIsPorPending] = useState(false);
  const [porPendingMessage, setPorPendingMessage] = useState<string | null>(null);

  const [remoteOrder, setRemoteOrder] = useState<any>(null);
  const [isVerifying, setIsVerifying] = useState(true);

  // UPI Payment State
  const [copiedUpi, setCopiedUpi] = useState(false);
  const [clientQrDataUrl, setClientQrDataUrl] = useState<string | null>(null);

  // PDF share (admin session required — available when admin views invoice directly)
  const [pdfShareError, setPdfShareError] = useState<string | null>(null);
  const { state: pdfState, share: sharePdf } = useInvoicePdfShare({
    onStateChange: (state, message) => {
      if (state === 'error') setPdfShareError(message || 'PDF share failed');
      if (state === 'done' || state === 'idle') setPdfShareError(null);
    },
  });

  const handleSharePdf = async () => {
    if (!order) return;
    setPdfShareError(null);
    await sharePdf(orderId, {
      customerName:  order.customerName,
      phone:         order.phone,
      invoiceNumber: order.invoiceNumber,
      totalAmount:   order.totalAmount,
      courierName:   order.courierName,
      awbNumber:     order.awbNumber,
      approvedAt:    order.approvedAt,
      createdAt:     order.createdAt,
    });
  };

  // Automatically authenticate if a valid token is present in URL or admin session is active
  React.useEffect(() => {
    let isMounted = true;

    async function checkAuthorization() {
      // 1. Check for token in URL query parameters
      const urlToken = typeof window !== 'undefined'
        ? new URLSearchParams(window.location.search).get('token')
        : null;

      if (urlToken && urlToken.trim()) {
        try {
          const res = await fetch(`/api/orders/${encodeURIComponent(orderId)}?token=${encodeURIComponent(urlToken.trim())}`);
          const json = await res.json();
          if (res.status === 409 || json.code === 'POR_PRICING_PENDING') {
            if (isMounted) {
              setIsPorPending(true);
              setPorPendingMessage(json.error || 'Invoice generation is blocked because one or more Price on Request items still require admin price settlement.');
              setIsVerifying(false);
            }
            return;
          }
          if (json.success && json.data && isMounted) {
            setRemoteOrder(json.data);
            setAuthorized(true);
            setIsVerifying(false);
            return;
          }
        } catch {
          // Token invalid or network error
        }
      }

      // 2. Check for authenticated store manager/admin session cookie
      try {
        const adminRes = await fetch('/api/admin/overview', {
          method: 'GET',
          credentials: 'include',
        });
        if (adminRes.ok && isMounted) {
          const orderRes = await fetch(`/api/orders/${encodeURIComponent(orderId)}`, {
            credentials: 'include',
          });
          const orderJson = await orderRes.json();
          if (orderRes.status === 409 || orderJson.code === 'POR_PRICING_PENDING') {
            if (isMounted) {
              setIsPorPending(true);
              setPorPendingMessage(orderJson.error || 'Invoice generation is blocked because one or more Price on Request items still require admin price settlement.');
              setIsVerifying(false);
            }
            return;
          }
          if (orderJson.success && orderJson.data && isMounted) {
            setRemoteOrder(orderJson.data);
            setAuthorized(true);
            setIsVerifying(false);
            return;
          }
        }
      } catch {
        // Not authenticated as admin
      }

      if (isMounted) {
        setIsVerifying(false);
      }
    }

    checkAuthorization();
    return () => {
      isMounted = false;
    };
  }, [orderId]);

  // Find order in memory or from verified remote fetch
  const order = orders.find(
    (o) => o.id.toLowerCase() === orderId.toLowerCase() || o.id.replace('MC-', '') === rawId
  ) || remoteOrder;

  const isPartner = isPartnerShipmentOrder(order);

  const handlePrint = () => {
    window.print();
  };

  const handleShareWhatsApp = () => {
    // Replaced by handleSharePdf — kept as no-op for safety
  };

  const handleCopyLink = () => {
    if (typeof window !== 'undefined') {
      navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  const handleCopyUpi = (upiId: string) => {
    if (!upiId) return;
    if (typeof window !== 'undefined' && navigator?.clipboard?.writeText) {
      navigator.clipboard.writeText(upiId);
      setCopiedUpi(true);
      setTimeout(() => setCopiedUpi(false), 2500);
    }
  };

  // Dynamic QR resolution for local memory orders or remote payloads
  React.useEffect(() => {
    if (!order) return;
    if (order.upiPayment?.qrDataUrl) {
      setClientQrDataUrl(order.upiPayment.qrDataUrl);
      return;
    }
    const balance = calculateOutstandingBalance(order);
    if (balance.isEligibleForPayment) {
      const upiId = order.upiPayment?.upiId || DEFAULT_BUSINESS_UPI_ID;
      const payeeName = order.upiPayment?.payeeName || DEFAULT_PAYEE_NAME;
      const uri = buildUpiUri({
        upiId,
        payeeName,
        amount: balance.outstanding,
        invoiceNumber: order.invoiceNumber || `INV-${order.id}`,
        orderId: order.id,
      });
      generateUpiQrDataUrl(uri).then(setClientQrDataUrl).catch(() => {});
    }
  }, [order]);

  // Gating Screen: Strictly block invoice rendering if order contains unresolved POR specimens
  const orderHasUnresolvedPor = Boolean(
    isPorPending ||
    (order && (
      order.hasUnresolvedPorItems ||
      (Array.isArray(order.items) && order.items.some((it: any) =>
        (it.priceOnRequest || it.pricingStatus === 'PENDING_POR' || it.product?.price === 0 || it.price === 0) &&
        (!it.agreedUnitPrice || it.agreedUnitPrice <= 0)
      ))
    ))
  );

  if (orderHasUnresolvedPor) {
    return (
      <div className="min-h-screen bg-[#02070c] text-white flex items-center justify-center p-4">
        <meta name="referrer" content="no-referrer" />
        <div className="max-w-lg w-full bg-[#071520] border border-amber-500/30 rounded-3xl p-8 space-y-6 shadow-2xl">
          <div className="text-center space-y-3">
            <div className="w-16 h-16 mx-auto rounded-2xl bg-amber-400/10 border border-amber-400/30 flex items-center justify-center text-3xl">
              ⏳
            </div>
            <div className="inline-block px-3 py-1 rounded-full bg-amber-500/10 border border-amber-500/20 text-[10px] font-mono font-bold uppercase tracking-wider text-amber-400">
              Price on Request Settlement Pending
            </div>
            <h2 className="text-xl font-bold text-white">Invoice Not Yet Available</h2>
            <p className="text-xs text-slate-400 leading-relaxed">
              Order <span className="font-mono text-cyan-400 font-bold">#{orderId}</span> contains rare specimen(s) whose bespoke pricing is currently being confirmed by our Marine Specialist Concierge.
            </p>
            <div className="p-4 rounded-2xl bg-slate-900/60 border border-slate-800 text-[11px] text-slate-300 text-left space-y-1">
              <span className="font-semibold text-amber-300 block">✦ Marine Creatures Financial Gating Active:</span>
              <p className="text-slate-400">
                Invoices cannot be issued with zero or unconfirmed prices. Once agreed pricing is settled and verified in Control OS, your official tax invoice and dispatch manifest will be immediately accessible here.
              </p>
            </div>
          </div>

          <div className="pt-2 border-t border-slate-800/80 space-y-3">
            <a
              href={`https://wa.me/${SITE_CONFIG.whatsapp.replace(/\D/g, '')}?text=${encodeURIComponent(`Hello Marine Creatures Concierge, I am inquiring about the price settlement for my order #${orderId}.`)}`}
              target="_blank"
              rel="noopener noreferrer"
              className="w-full h-11 rounded-xl bg-emerald-500/15 border border-emerald-500/30 hover:bg-emerald-500/25 text-emerald-300 text-xs font-semibold flex items-center justify-center gap-2 transition-all"
            >
              <span>💬</span>
              <span>Connect with Concierge on WhatsApp</span>
            </a>

            <div className="flex justify-between items-center text-xs text-slate-500 pt-1">
              <Link href="/marketplace" className="hover:text-slate-300 transition-colors">
                ← Return to Storefront
              </Link>
              <Link href="/admin" className="hover:text-cyan-400 transition-colors">
                Admin Control OS →
              </Link>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Cryptographic Token Verification Gate — strictly prevents public harvesting of customer invoices
  if (!authorized) {
    const handleVerify = async (e: React.FormEvent) => {
      e.preventDefault();
      const cleanToken = tokenInput.trim();
      if (!cleanToken) {
        setTokenError('Please enter a valid invoice access token');
        return;
      }

      setIsVerifying(true);
      setTokenError(null);
      try {
        const res = await fetch(`/api/orders/${encodeURIComponent(orderId)}?token=${encodeURIComponent(cleanToken)}`);
        const result = await res.json();
        if (res.status === 409 || result.code === 'POR_PRICING_PENDING') {
          setIsPorPending(true);
          setPorPendingMessage(result.error || 'Invoice generation is blocked because one or more Price on Request items still require admin price settlement.');
          setIsVerifying(false);
          return;
        }
        if (result.success && result.data) {
          setRemoteOrder(result.data);
          setAuthorized(true);
          if (typeof window !== 'undefined') {
            const newUrl = `${window.location.pathname}?token=${encodeURIComponent(cleanToken)}`;
            window.history.replaceState({}, '', newUrl);
          }
        } else {
          setVerifyAttempts((prev) => prev + 1);
          setTokenError(result.error || 'Invalid or expired invoice access token');
        }
      } catch {
        setTokenError('Verification request failed. Please check your connection.');
      } finally {
        setIsVerifying(false);
      }
    };

    const whatsappRequestUrl = `https://wa.me/${SITE_CONFIG.whatsapp.replace(/\D/g, '')}?text=${encodeURIComponent(`Hello Marine Creatures, I would like to request the authenticated invoice access link for my order #${orderId}.`)}`;

    return (
      <div className="min-h-screen bg-[#02070c] text-white flex items-center justify-center p-4">
        <meta name="referrer" content="no-referrer" />
        <div className="max-w-md w-full bg-[#071520] border border-slate-800 rounded-3xl p-8 space-y-6 shadow-2xl">
          <div className="text-center space-y-2">
            <div className="w-14 h-14 mx-auto rounded-2xl bg-cyan-400/10 border border-cyan-400/30 flex items-center justify-center text-2xl">
              🔐
            </div>
            <h2 className="text-xl font-bold text-white">Secure Invoice Access</h2>
            <p className="text-xs text-slate-400 leading-relaxed">
              Official Tax Invoices contain confidential client address and dispatch records.
              To view order <span className="font-mono text-cyan-400">#{orderId}</span>, please provide your secure access token or request an authenticated link.
            </p>
          </div>

          <form onSubmit={handleVerify} className="space-y-4">
            <div>
              <label htmlFor="token-input" className="block text-[11px] font-semibold text-slate-300 uppercase tracking-wider mb-2">
                Access Token
              </label>
              <input
                id="token-input"
                type="text"
                placeholder="Paste 64-character token"
                value={tokenInput}
                onChange={(e) => setTokenInput(e.target.value.trim())}
                className="w-full h-12 px-4 rounded-xl bg-slate-900 border border-slate-700 text-white text-xs font-mono placeholder:text-slate-600 focus:outline-none focus:border-cyan-400 transition-colors"
                autoFocus
                disabled={isVerifying || verifyAttempts >= 10}
              />
              {tokenError && (
                <p className="text-xs text-red-400 mt-2 text-center">
                  ✕ {tokenError}
                </p>
              )}
            </div>

            <button
              type="submit"
              disabled={!tokenInput || isVerifying || verifyAttempts >= 10}
              className="w-full h-12 rounded-xl bg-cyan-400 hover:bg-cyan-300 disabled:bg-slate-700 disabled:text-slate-500 text-slate-950 font-bold text-xs tracking-wider uppercase transition-all active:scale-[0.98]"
            >
              {isVerifying ? 'Verifying Authorization…' : 'Unlock Tax Invoice →'}
            </button>
          </form>

          <div className="pt-2 border-t border-slate-800/80 space-y-3">
            <a
              href={whatsappRequestUrl}
              target="_blank"
              rel="noopener noreferrer"
              referrerPolicy="no-referrer"
              className="w-full h-11 rounded-xl bg-emerald-500/15 border border-emerald-500/30 hover:bg-emerald-500/25 text-emerald-300 text-xs font-semibold flex items-center justify-center gap-2 transition-all"
            >
              <span>💬</span>
              <span>Request Link via WhatsApp Concierge</span>
            </a>

            <div className="flex justify-between items-center text-xs text-slate-500 pt-1">
              <Link href="/marketplace" className="hover:text-slate-300 transition-colors">
                ← Storefront
              </Link>
              <Link href="/admin" className="hover:text-cyan-400 transition-colors">
                Admin Portal →
              </Link>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (!order) {
    return (
      <div className="min-h-screen bg-[#02070c] text-white flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-[#071520] border border-slate-800 rounded-3xl p-8 text-center space-y-4 shadow-2xl">
          <span className="text-4xl block">🧾</span>
          <h2 className="text-xl font-bold text-white">Invoice Not Found</h2>
          <p className="text-xs text-slate-400">
            No order matching reference <span className="text-cyan-400 font-mono font-bold">#{orderId}</span> was located in the registry.
          </p>
          <div className="pt-2 flex justify-center gap-3">
            <Link
              href="/marketplace"
              className="px-5 py-2.5 rounded-xl bg-cyan-400 text-slate-950 text-xs font-bold uppercase tracking-wider"
            >
              Explore Storefront
            </Link>
            <Link
              href="/admin"
              className="px-5 py-2.5 rounded-xl bg-slate-800 text-slate-300 text-xs font-semibold"
            >
              Admin Portal
            </Link>
          </div>
        </div>
      </div>
    );
  }

  // Strict packaging guard: Invoice is only generated after order is marked as Packed (Stage 3) or later
  const isPackedOrLater = ['packed', 'dispatched', 'delivered'].includes(order.currentStep);

  if (!isPackedOrLater) {
    return (
      <div className="marine-invoice-view min-h-screen bg-[#02070c] text-white flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-[#071520] border border-amber-500/40 rounded-3xl p-8 text-center space-y-5 shadow-2xl relative overflow-hidden">
          <div className="w-16 h-16 mx-auto rounded-2xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-3xl shadow-inner">
            📦
          </div>
          <div className="space-y-1.5">
            <span className="inline-block px-3 py-1 rounded-full bg-amber-500/15 border border-amber-500/30 text-amber-400 font-bold text-[10px] uppercase tracking-wider">
              Packaging Verification Required
            </span>
            <h2 className="text-xl font-black text-white tracking-wide">
              Invoice Locked Until Packed
            </h2>
            <p className="text-xs text-slate-400 leading-relaxed">
              Official Invoices &amp; Dispatch Manifests are strictly released only after livestock completes quarantine and is verified and sealed in <strong className="text-slate-200">Stage 3: Thermal Pod Packaging</strong>.
            </p>
          </div>

          <div className="p-4 rounded-2xl bg-slate-900/80 border border-slate-800 text-left text-xs space-y-2">
            <div className="flex justify-between items-center">
              <span className="text-slate-400">Order Ref:</span>
              <span className="font-mono font-bold text-cyan-400">#{order.id}</span>
            </div>
            <div className="flex justify-between items-center">
              <span className="text-slate-400">Customer:</span>
              <span className="font-semibold text-white">{order.customerName}</span>
            </div>
            <div className="flex justify-between items-center">
              <span className="text-slate-400">Current Milestone:</span>
              <span className="px-2 py-0.5 rounded-md bg-amber-500/20 text-amber-300 font-medium capitalize">
                {order.currentStep === 'placed' ? 'Step 1: Order Placed' : 'Step 2: Quarantine Clearance'}
              </span>
            </div>
            <div className="flex justify-between items-center pt-2 border-t border-slate-800/80 text-[11px]">
              <span className="text-slate-500">Unlocks At:</span>
              <span className="text-emerald-400 font-bold">Step 3: Thermal Pod Packed 📦</span>
            </div>
          </div>

          <div className="pt-2 flex justify-center gap-3">
            <Link
              href="/marketplace"
              className="px-5 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-slate-300 text-xs font-semibold border border-slate-800 transition-all"
            >
              ← Storefront
            </Link>
            <Link
              href="/admin"
              className="px-5 py-2.5 rounded-xl bg-cyan-400 hover:bg-cyan-300 text-slate-950 text-xs font-bold uppercase tracking-wider transition-all shadow-md"
            >
              Admin Portal
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const invoiceNumber = order.invoiceNumber || `INV-${order.id}`;
  const invoiceDate = formatExecutiveDate(order.approvedAt || order.createdAt);

  // Amount in words calculation helper
  const numberToWords = (num: number): string => {
    const a = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
    const b = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
    if (num === 0) return 'Zero';
    if (num < 20) return a[num];
    if (num < 100) return b[Math.floor(num / 10)] + (num % 10 !== 0 ? ' ' + a[num % 10] : '');
    if (num < 1000) return a[Math.floor(num / 100)] + ' Hundred' + (num % 100 !== 0 ? ' and ' + numberToWords(num % 100) : '');
    if (num < 100000) return numberToWords(Math.floor(num / 1000)) + ' Thousand' + (num % 1000 !== 0 ? ' ' + numberToWords(num % 1000) : '');
    if (num < 10000000) return numberToWords(Math.floor(num / 100000)) + ' Lakh' + (num % 100000 !== 0 ? ' ' + numberToWords(num % 100000) : '');
    return `${num}`;
  };

  return (
    <div className="marine-invoice-view min-h-screen bg-[#02070c] py-6 sm:py-10 px-3 sm:px-6 flex flex-col items-center">
      {/* Top Action Bar (Hidden during print) */}
      <div className="w-full max-w-4xl mb-5 flex items-center justify-between gap-3 flex-wrap print:hidden">
        <div className="flex items-center gap-2">
          <Link
            href="/marketplace"
            className="h-10 px-3.5 rounded-xl bg-slate-900 border border-slate-800 text-slate-300 hover:text-white text-xs font-semibold flex items-center gap-1.5 transition-all"
          >
            <span>←</span>
            <span>Storefront</span>
          </Link>
          <Link
            href="/admin"
            className="h-10 px-3.5 rounded-xl bg-slate-900 border border-slate-800 text-slate-300 hover:text-white text-xs font-semibold flex items-center gap-1.5 transition-all"
          >
            <span>⚙️</span>
            <span>Admin Orders</span>
          </Link>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            onClick={handleCopyLink}
            className="h-10 px-3.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-800 text-xs font-semibold flex items-center gap-1.5 transition-all"
          >
            <span>🔗</span>
            <span>{copied ? 'Link Copied!' : 'Copy Link'}</span>
          </button>

          <button
            onClick={handleSharePdf}
            disabled={pdfState === 'loading' || pdfState === 'sharing'}
            className={`h-10 px-4 rounded-xl text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 shadow-md active:scale-95 transition-all ${
              pdfState === 'loading' || pdfState === 'sharing'
                ? 'bg-emerald-600/50 text-slate-300 cursor-wait'
                : 'bg-emerald-500 hover:bg-emerald-400 text-slate-950'
            }`}
            title="Generate PDF and share via WhatsApp"
          >
            {pdfState === 'loading' || pdfState === 'sharing' ? (
              <>
                <span className="animate-spin text-sm">⏳</span>
                <span>Preparing PDF…</span>
              </>
            ) : (
              <>
                <span>📄</span>
                <span>Share PDF via WhatsApp</span>
              </>
            )}
          </button>
          {pdfShareError && (
            <span className="text-xs text-red-400 bg-red-500/10 border border-red-500/20 rounded-xl px-3 py-2">
              ⚠️ {pdfShareError}
            </span>
          )}

          <button
            onClick={handlePrint}
            className="h-10 px-4 rounded-xl bg-cyan-400 hover:bg-cyan-300 text-slate-950 text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 shadow-md active:scale-95 transition-all"
          >
            <span>🖨️</span>
            <span>Print / Save PDF</span>
          </button>
        </div>
      </div>

      {/* Main Tax Invoice Sheet */}
      <div
        id="tax-invoice-sheet"
        className="w-full max-w-4xl bg-[#071520] text-slate-200 border border-slate-800 rounded-3xl p-6 sm:p-10 shadow-2xl space-y-6 print:bg-white print:text-black print:border-none print:shadow-none print:p-0 print:m-0 print:w-full print:max-w-none print:rounded-none"
      >
        {/* Header: Company Insignia & Registry Info */}
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-6 pb-6 border-b border-slate-800 print:border-black/20">
          <div className="space-y-1.5">
            <div className="flex items-center gap-3.5">
              <div className="relative w-14 h-14 sm:w-16 sm:h-16 rounded-2xl overflow-hidden border border-cyan-400/40 bg-white flex-shrink-0 shadow-lg print:border-black/30">
                <Image
                  src="/logo.png"
                  alt="Marine Creatures Official Emblem"
                  fill
                  className="object-contain p-1"
                  priority
                />
              </div>
              <div>
                <h1 className="text-xl sm:text-2xl font-black text-white tracking-wider print:text-black uppercase">
                  Marine Creatures
                </h1>
                <p className="text-[11px] font-semibold text-cyan-400 print:text-slate-700 tracking-widest uppercase">
                  Bringing Ocean at your Doorstep
                </p>
              </div>
            </div>

            <div className="text-xs text-slate-400 print:text-slate-600 space-y-0.5 pt-2 leading-relaxed">
              <p className="font-semibold text-slate-300 print:text-black">Marine Creatures Aquatics Private Limited</p>
              <p>Registered Studio: {SITE_CONFIG.address}</p>
              <p>Hotline: {SITE_CONFIG.phone} | Support: {SITE_CONFIG.email}</p>
              <p className="font-mono text-[11px] text-slate-400 print:text-slate-600">
                Registry: <span className="font-bold text-slate-300 print:text-black">Kolkata, West Bengal</span> • Live Marine Cargo Permitted
              </p>
            </div>
          </div>

          {/* Invoice Badge Block */}
          <div className="sm:text-right space-y-2">
            <div className="inline-block px-3.5 py-1 rounded-xl bg-cyan-400/15 border border-cyan-400/30 text-cyan-300 font-bold text-xs uppercase tracking-wider print:bg-slate-100 print:text-black print:border-black/30">
              Invoice &amp; Dispatch Manifest
            </div>

            <div className="text-xs space-y-1">
              <p>
                <span className="text-slate-400 print:text-slate-600">Invoice No:</span>{' '}
                <span className="font-mono font-bold text-white print:text-black">{invoiceNumber}</span>
              </p>
              <p>
                <span className="text-slate-400 print:text-slate-600">Invoice Date:</span>{' '}
                <span className="font-mono text-slate-300 print:text-black">{invoiceDate}</span>
              </p>
              <p>
                <span className="text-slate-400 print:text-slate-600">Order Ref:</span>{' '}
                <span className="font-mono font-bold text-cyan-400 print:text-black">#{order.id}</span>
              </p>
              <p>
                <span className="text-slate-400 print:text-slate-600">Status:</span>{' '}
                <span className={`font-bold ${order.isApproved ? 'text-emerald-400 print:text-black' : 'text-amber-400 print:text-black'}`}>
                  {order.isApproved ? '✓ APPROVED & VERIFIED' : '● PENDING CONCIERGE APPROVAL'}
                </span>
              </p>
            </div>
          </div>
        </div>

        {/* Consignee / Billed To Block & Transit Details */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
          {/* Client Details */}
          <div className="p-4 rounded-2xl bg-slate-900/70 border border-slate-800 print:bg-slate-50 print:border-black/20 space-y-1.5">
            <span className="text-[10px] font-bold text-cyan-400 print:text-black uppercase tracking-wider block mb-1">
              Billed To / Consignee
            </span>
            <p className="text-sm font-bold text-white print:text-black">
              👤 {order.customerName}
            </p>
            <p className="text-slate-300 print:text-slate-800">
              📞 +91 {order.phone}
            </p>
            <p className="text-slate-300 print:text-slate-800 leading-relaxed">
              📍 <span className="font-medium">{order.address}</span>
            </p>
            <p className="text-slate-400 print:text-slate-600 font-medium">
              City &amp; PIN: {order.city} - {order.pincode}
            </p>
            {order.orderNotes && (
              <p className="text-[11px] text-amber-300/90 print:text-black italic pt-1">
                Note: {order.orderNotes}
              </p>
            )}
          </div>

          {/* Transit & Fulfillment Manifest */}
          {isPartner ? (
            <div className="p-4 rounded-2xl bg-slate-900/70 border border-slate-800 print:bg-slate-50 print:border-black/20 space-y-1.5">
              <span className="text-[10px] font-bold text-cyan-400 print:text-black uppercase tracking-wider block mb-1">
                Live Air Cargo Dispatch Details
              </span>
              <div className="grid grid-cols-2 gap-y-1.5 pt-0.5">
                <div>
                  <span className="text-[11px] text-slate-400 print:text-slate-600 block">Carrier Partner</span>
                  <span className="font-semibold text-white print:text-black">
                    {order.courierName || 'Priority Air Cargo Express'}
                  </span>
                </div>
                <div>
                  <span className="text-[11px] text-slate-400 print:text-slate-600 block">Air Waybill (AWB)</span>
                  <span className="font-mono font-bold text-cyan-300 print:text-black">
                    {order.awbNumber || 'EXP-AIR-PENDING'}
                  </span>
                </div>
                <div>
                  <span className="text-[11px] text-slate-400 print:text-slate-600 block">Est. Delivery</span>
                  <span className="text-white print:text-black">{order.estimatedDelivery || 'Within 24-48 Hours'}</span>
                </div>
                <div>
                  <span className="text-[11px] text-slate-400 print:text-slate-600 block">Packaging Standard</span>
                  <span className="text-emerald-400 print:text-black font-semibold">Climate Thermal Pod</span>
                </div>
              </div>
            </div>
          ) : (
            <div className="p-4 rounded-2xl bg-slate-900/70 border border-slate-800 print:bg-slate-50 print:border-black/20 space-y-1.5">
              <span className="text-[10px] font-bold text-cyan-400 print:text-black uppercase tracking-wider block mb-1">
                Fulfillment &amp; Delivery Details
              </span>
              <div className="grid grid-cols-2 gap-y-1.5 pt-0.5">
                <div>
                  <span className="text-[11px] text-slate-400 print:text-slate-600 block">Fulfillment Mode</span>
                  <span className="font-semibold text-white print:text-black">
                    Direct Local Delivery / Handover
                  </span>
                </div>
                <div>
                  <span className="text-[11px] text-slate-400 print:text-slate-600 block">Transit Method</span>
                  <span className="text-slate-300 print:text-slate-800 font-medium">
                    Direct Concierge Handover
                  </span>
                </div>
                <div>
                  <span className="text-[11px] text-slate-400 print:text-slate-600 block">Est. Delivery</span>
                  <span className="text-white print:text-black">{order.estimatedDelivery || 'Direct Concierge Handover'}</span>
                </div>
                <div>
                  <span className="text-[11px] text-slate-400 print:text-slate-600 block">Packaging Standard</span>
                  <span className="text-emerald-400 print:text-black font-semibold">Climate Thermal Pod</span>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Itemized Specimens Table */}
        <div className="overflow-x-auto rounded-2xl border border-slate-800 print:border-black/30">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-800 bg-slate-950/80 text-slate-400 font-semibold uppercase tracking-wider print:bg-slate-100 print:text-black print:border-black/30">
                <th className="p-3 w-12 text-center">#</th>
                <th className="p-3">Product</th>
                <th className="p-3">Variant</th>
                <th className="p-3 text-center">SKU</th>
                <th className="p-3 text-center">Qty</th>
                <th className="p-3 text-right">Unit Price</th>
                <th className="p-3 text-right">Total</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60 print:divide-black/20">
              {order.items?.map((item: any, idx: number) => {
                const rawName = item.product?.name || item.name || 'Marine Item';
                const explicitVariant = item.variantName || item.product?.variantName;
                const splitParts = rawName.includes(' — ') ? rawName.split(' — ') : null;
                const displayProductName =
                  explicitVariant && rawName.endsWith(` — ${explicitVariant}`)
                    ? rawName.slice(0, rawName.length - ` — ${explicitVariant}`.length)
                    : splitParts
                      ? splitParts[0]
                      : rawName;
                const displayVariant =
                  explicitVariant || (splitParts && splitParts.length > 1 ? splitParts.slice(1).join(' — ') : 'Standard');
                const displaySku = item.sku || item.product?.sku || item.variantId || item.id || '—';
                const unitPrice = typeof item.agreedUnitPrice === 'number' && item.agreedUnitPrice > 0
                  ? item.agreedUnitPrice
                  : (item.price && item.price > 0 ? item.price : (item.product?.price || 0));

                return (
                <tr key={idx} className="hover:bg-slate-900/30 print:hover:bg-transparent">
                  <td className="p-3 text-center font-mono text-slate-500 print:text-slate-700">{idx + 1}</td>
                  <td className="p-3">
                    <div className="font-bold text-white print:text-black text-xs sm:text-sm">
                      {displayProductName}
                    </div>
                    <div className="text-[11px] text-slate-400 print:text-slate-600">
                      Category: {item.product?.categoryLabel || item.category || 'Marine Supplies'} • HSN: 0301
                    </div>
                    {(item.warranty?.hasWarranty || item.product?.warranty?.enabled) ? (
                      <div className="text-[11px] text-cyan-400 print:text-sky-700 font-semibold flex items-center gap-1 mt-0.5">
                        <span>🛡️</span>
                        <span>
                          {item.warranty?.durationValue || item.product?.warranty?.durationValue} {item.warranty?.durationUnit || item.product?.warranty?.durationUnit} ({item.warranty?.provider === 'seller' || item.product?.warranty?.provider === 'seller' ? 'Seller' : 'Manufacturer'} Warranty)
                        </span>
                      </div>
                    ) : (
                      <div className="text-[11px] text-slate-500 print:text-slate-600 mt-0.5">
                        Warranty: No Warranty
                      </div>
                    )}
                  </td>
                  <td className="p-3 text-slate-200 print:text-black font-medium">{displayVariant}</td>
                  <td className="p-3 text-center font-mono text-slate-400 print:text-slate-700 text-[11px]">{displaySku}</td>
                  <td className="p-3 text-center font-mono font-bold text-white print:text-black">{item.quantity}</td>
                  <td className="p-3 text-right font-mono text-slate-300 print:text-black">
                    ₹{unitPrice.toLocaleString('en-IN')}
                  </td>
                  <td className="p-3 text-right font-mono font-bold text-cyan-300 print:text-black">
                    ₹{(unitPrice * item.quantity).toLocaleString('en-IN')}
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Financial Calculation & Breakdown */}
        <div className="flex flex-col md:flex-row justify-between gap-6 pt-2">
          {/* Terms & Acclimation Guarantee */}
          <div className="flex-1 space-y-3">
            <div className="p-3.5 rounded-xl bg-slate-900/50 border border-slate-800 print:bg-slate-50 print:border-black/20 text-[11px] leading-relaxed">
              <span className="font-bold text-emerald-400 print:text-black uppercase block mb-1">
                🔒 48-Hour Live Arrival Guarantee (LAG) Active
              </span>
              <p className="text-slate-400 print:text-slate-700">
                Specimens are packed in specialized medical-grade pure oxygen bags inside multi-layer thermal polystyrene pods. Acclimate slowly via drip transfer method over 45 minutes upon unboxing.
              </p>
            </div>

            <div className="text-[11px] text-slate-400 print:text-slate-600 italic">
              * In Words: <span className="font-semibold text-slate-300 print:text-black capitalize">{numberToWords(order.totalAmount)} Rupees Only</span>
            </div>
          </div>

          {/* Totals Table */}
          <div className="w-full md:w-80 space-y-2 text-xs">
            <div className="flex justify-between py-1 border-b border-slate-800/80 print:border-black/20">
              <span className="text-slate-400 print:text-slate-600">Specimen Subtotal:</span>
              <span className="font-mono font-semibold text-white print:text-black">
                ₹{(order.subtotal ?? order.totalAmount).toLocaleString('en-IN')}
              </span>
            </div>
            {order.coupon && order.coupon.discountAmount > 0 && (
              <div className="flex justify-between py-1 border-b border-slate-800/80 print:border-black/20 text-emerald-400 print:text-emerald-700">
                <span className="font-medium">Coupon Discount ({order.coupon.code}):</span>
                <span className="font-mono font-semibold">
                  -₹{order.coupon.discountAmount.toLocaleString('en-IN')}
                </span>
              </div>
            )}
            <div className="flex justify-between py-1 border-b border-slate-800/80 print:border-black/20">
              <span className="text-slate-400 print:text-slate-600">Applicable Taxes &amp; Packaging:</span>
              <span className="font-mono text-emerald-400 print:text-black font-semibold">
                Included (₹0 Extra)
              </span>
            </div>
            <div className="flex justify-between py-1 border-b border-slate-800/80 print:border-black/20">
              <span className="text-slate-400 print:text-slate-600">Thermal Pod Packaging:</span>
              <span className="text-emerald-400 print:text-black font-semibold">FREE (₹0)</span>
            </div>
            <div className="flex justify-between py-1 border-b border-slate-800/80 print:border-black/20">
              <span className="text-slate-400 print:text-slate-600">
                {isPartner ? 'Priority Cargo Air Transit:' : 'Local Delivery / Handover:'}
              </span>
              <span className="text-emerald-400 print:text-black font-semibold">FREE (₹0)</span>
            </div>
            <div className="flex justify-between py-2 text-sm font-bold bg-cyan-400/10 print:bg-slate-100 p-2.5 rounded-xl">
              <span className="text-white print:text-black">Total Amount Payable:</span>
              <span className="text-base text-cyan-300 print:text-black font-mono">
                ₹{order.totalAmount.toLocaleString('en-IN')}
              </span>
            </div>
          </div>
        </div>

        {/* ── UPI Instant Payment & Settlement Section ── */}
        {(() => {
          const balance = calculateOutstandingBalance(order);
          const activeQr = clientQrDataUrl || order.upiPayment?.qrDataUrl;
          const activeUpiId = order.upiPayment?.upiId || DEFAULT_BUSINESS_UPI_ID;
          const activePayee = order.upiPayment?.payeeName || DEFAULT_PAYEE_NAME;
          const activeUri =
            order.upiPayment?.upiUri ||
            (balance.isEligibleForPayment
              ? buildUpiUri({
                  upiId: activeUpiId,
                  payeeName: activePayee,
                  amount: balance.outstanding,
                  invoiceNumber: order.invoiceNumber || `INV-${order.id}`,
                  orderId: order.id,
                })
              : '');

          if (balance.isEligibleForPayment && activeQr) {
            return (
              <div className="p-5 sm:p-6 rounded-2xl bg-[#07131e] border border-cyan-500/30 shadow-2xl print:bg-slate-50 print:border-black/30 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-slate-800/80 print:border-black/20">
                  <div className="flex items-center gap-2.5">
                    <span className="text-xl">⚡</span>
                    <div>
                      <h3 className="text-sm font-bold text-white print:text-black uppercase tracking-wider flex items-center gap-2">
                        <span>Instant UPI Settlement</span>
                        <span className="px-2 py-0.5 rounded-full text-[10px] bg-cyan-400/10 border border-cyan-400/30 text-cyan-300 print:text-sky-800 font-mono">
                          NPCI Certified UPI
                        </span>
                      </h3>
                      <p className="text-[11px] text-slate-400 print:text-slate-600">
                        Scan with Google Pay, PhonePe, Paytm, or any compatible banking application
                      </p>
                    </div>
                  </div>
                  <div className="text-left sm:text-right">
                    <span className="text-[10px] uppercase font-bold text-slate-400 print:text-slate-600 block">
                      Outstanding Balance
                    </span>
                    <span className="text-lg font-mono font-bold text-cyan-300 print:text-black">
                      ₹{balance.outstanding.toLocaleString('en-IN')}
                    </span>
                  </div>
                </div>

                <div className="flex flex-col md:flex-row items-center gap-6">
                  {/* Dynamic QR Display */}
                  <div className="flex flex-col items-center bg-white p-3.5 rounded-2xl border border-white/20 shadow-md shrink-0">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={activeQr}
                      alt={`UPI Payment QR for Invoice ${order.invoiceNumber || order.id}`}
                      className="w-40 h-40 object-contain rounded-lg"
                    />
                    <span className="text-[10px] font-mono font-bold text-slate-800 uppercase tracking-widest mt-2 flex items-center gap-1">
                      <span>🔒</span> Scan to Pay
                    </span>
                  </div>

                  {/* Settlement Instructions & Actions */}
                  <div className="flex-1 space-y-3.5 text-xs w-full">
                    {balance.isPartial && balance.amountPaid > 0 && (
                      <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-300 text-[11px] flex items-center justify-between">
                        <span>Partially Paid: <strong>₹{balance.amountPaid.toLocaleString('en-IN')}</strong></span>
                        <span>Remaining Balance: <strong>₹{balance.outstanding.toLocaleString('en-IN')}</strong></span>
                      </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-slate-900/60 print:bg-white p-3.5 rounded-xl border border-slate-800 print:border-black/20">
                      <div>
                        <span className="text-[10px] uppercase font-bold text-slate-400 print:text-slate-600 block mb-0.5">
                          Business Payee
                        </span>
                        <span className="font-semibold text-white print:text-black">
                          {activePayee}
                        </span>
                      </div>
                      <div>
                        <span className="text-[10px] uppercase font-bold text-slate-400 print:text-slate-600 block mb-0.5">
                          Business UPI ID
                        </span>
                        <div className="flex items-center gap-2">
                          <span className="font-mono font-semibold text-cyan-300 print:text-black">
                            {activeUpiId}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleCopyUpi(activeUpiId)}
                            className="px-2 py-0.5 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-300 text-[10px] font-mono transition-colors print:hidden"
                            title="Copy UPI ID"
                          >
                            {copiedUpi ? '✓ Copied' : 'Copy'}
                          </button>
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-3 pt-1">
                      {activeUri && (
                        <a
                          href={activeUri}
                          className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-cyan-400 hover:bg-cyan-300 text-slate-950 font-bold uppercase tracking-wider text-xs shadow-lg shadow-cyan-400/20 transition-all print:hidden"
                        >
                          <span>📱</span>
                          <span>Pay ₹{balance.outstanding.toLocaleString('en-IN')} with UPI</span>
                        </a>
                      )}

                      <span className="text-[10px] text-slate-400 print:text-slate-600 italic">
                        Preferred: Google Pay • Also supports PhonePe, Paytm &amp; all BHIM UPI apps
                      </span>
                    </div>

                    <p className="text-[10px] text-slate-500 print:text-slate-600 leading-relaxed pt-1">
                      🔒 Bank Settlement Verification: Scanning this QR or launching your UPI app initiates a secure transfer directly to Marine Creatures. In accordance with fiscal compliance, invoice records reconcile automatically upon authoritative account confirmation.
                    </p>
                  </div>
                </div>
              </div>
            );
          }

          if (balance.isFullyPaid || order.upiPayment?.reason === 'FULLY_PAID') {
            return (
              <div className="p-4 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 print:bg-emerald-50 print:text-emerald-900 print:border-emerald-300 flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <span className="text-xl">✅</span>
                  <div>
                    <h4 className="text-xs font-bold uppercase tracking-wider">Payment Settled in Full</h4>
                    <p className="text-[11px] text-emerald-400/80 print:text-emerald-800">
                      Total of ₹{(order.totalAmount || 0).toLocaleString('en-IN')} reconciled. No outstanding balance remains. Active payment QR is deactivated.
                    </p>
                  </div>
                </div>
                <span className="px-3 py-1 rounded-full bg-emerald-500/20 text-emerald-300 font-mono text-[10px] font-bold uppercase">
                  PAID
                </span>
              </div>
            );
          }

          if (balance.isCancelled || order.upiPayment?.reason === 'CANCELLED') {
            return (
              <div className="p-4 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-rose-300 print:bg-rose-50 print:text-rose-900 print:border-rose-300 flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <span className="text-xl">⚠️</span>
                  <div>
                    <h4 className="text-xs font-bold uppercase tracking-wider">Invoice Cancelled / Void</h4>
                    <p className="text-[11px] text-rose-400/80 print:text-rose-800">
                      This order was marked as cancelled. Payment requests are deactivated.
                    </p>
                  </div>
                </div>
                <span className="px-3 py-1 rounded-full bg-rose-500/20 text-rose-300 font-mono text-[10px] font-bold uppercase">
                  VOID
                </span>
              </div>
            );
          }

          return null;
        })()}

        {/* Bottom Signatory & Verified Consignment Block */}
        <div className="pt-6 border-t border-slate-800 print:border-black/20 flex flex-col sm:flex-row items-center justify-between gap-6">
          {/* Verified Consignment Info */}
          <div className="text-left space-y-1">
            <p className="font-bold text-white print:text-black uppercase text-xs">Marine Creatures Aquatics Private Limited</p>
            <p className="text-[11px] text-slate-400 print:text-slate-600">Registered Studio: Kolkata, West Bengal, India</p>
            <p className="text-[11px] text-slate-400 print:text-slate-600">Hotline: +91 93304 36603 • concierge@marinecreatures.com</p>
          </div>

          {/* Owner Signature Block */}
          <div className="text-right sm:pr-4 flex flex-col items-end">
            <span className="text-[10px] uppercase font-bold tracking-wider text-slate-400 print:text-slate-600 block mb-1">
              For Marine Creatures Aquatics Pvt. Ltd.
            </span>

            {/* Signature Graphic: uploaded custom image or default authentic handwritten signature */}
            <div className="h-16 flex items-center justify-end py-1">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={ownerSignature || '/signature.png'}
                alt="Authorized Signature - Suraj Shasmal"
                className="max-h-14 max-w-[170px] object-contain rounded-lg p-1 bg-white/95 border border-slate-700/40 shadow-sm print:bg-transparent print:border-none print:shadow-none print:p-0 print:mix-blend-multiply"
              />
            </div>

            <div className="border-t border-slate-700 print:border-black pt-1 w-44 text-right">
              <span className="text-xs font-bold text-white print:text-black block leading-tight">
                Authorized Signatory
              </span>
              <span className="text-[10px] text-slate-400 print:text-slate-600 leading-none">
                Founder &amp; Master Aquarist
              </span>
            </div>
          </div>
        </div>

        {/* Footer Note */}
        <div className="text-[10px] text-slate-500 print:text-slate-600 text-center pt-4 border-t border-slate-800/40 print:border-none leading-relaxed">
          This is a computer-generated luxury tax invoice and dispatch certificate requiring no physical stamp.
          Bringing Ocean at your Doorstep • Kolkata, India.
        </div>
      </div>
    </div>
  );
}
