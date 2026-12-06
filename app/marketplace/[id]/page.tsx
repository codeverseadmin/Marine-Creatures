import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import Link from 'next/link';
import { PRODUCTS, Product } from '@/lib/data/products';
import { ProductDetailView } from '@/components/marketplace/ProductDetailView';
import { SITE_CONFIG } from '@/lib/config';
import { generateProductJsonLd, generateBreadcrumbJsonLd } from '@/lib/seo/structuredData';
import { CATALOG_SEO_MAP } from '@/lib/seo/catalogSeoData';
import { resolveAuthoritativeProduct } from '@/lib/services/product-resolution';
import { getExplainableRecommendations } from '@/lib/data/product-recommendations';

export const dynamic = 'force-dynamic';

interface Props {
  params: Promise<{ id: string }>;
  searchParams?: Promise<{ variant?: string }>;
}

// Dedicated high-intent semantic aliases for the Nemo product cluster
const NEMO_ALIASES: Record<
  string,
  { parentId: string; variantId: string; title: string; metaDesc: string }
> = {
  'nemo-e450': {
    parentId: 'nemo-extreme-led',
    variantId: 'e450',
    title: 'Nemo E450 Aquarium Light — 24W App-Controlled Marine LED (45–60 cm)',
    metaDesc:
      'Official Nemo E450 smart marine aquarium LED light for 45–60 cm tanks. 24W output, 4-channel Bluetooth app control, sunrise/sunset scheduling, and reef fluorescence.',
  },
  'nemo-e600': {
    parentId: 'nemo-extreme-led',
    variantId: 'e600',
    title: 'Nemo E600 Aquarium Light — 36W App-Controlled Marine LED (60–80 cm)',
    metaDesc:
      'Official Nemo E600 marine aquarium light for 60–80 cm tanks. 36W power, aircraft-grade aluminum heatsink, sliding brackets, and 4-channel spectrum control.',
  },
  'nemo-e900': {
    parentId: 'nemo-extreme-led',
    variantId: 'e900',
    title: 'Nemo E900 Aquarium Light — 60W App-Controlled Marine LED (90–110 cm)',
    metaDesc:
      'High-PAR Nemo E900 marine reef light for 90–110 cm aquariums. 60W output, independent UV/Royal Blue/Deep Blue channels, and 24h IoT light cycle automation.',
  },
  'nemo-e1200': {
    parentId: 'nemo-extreme-led',
    variantId: 'e1200',
    title: 'Nemo E1200 Aquarium Light — 72W App-Controlled Marine LED (120–140 cm)',
    metaDesc:
      'Full 4-foot reef coverage with Nemo E1200 smart LED light for 120–140 cm aquariums. 72W power, anodized aluminum body, and precision smartphone app control.',
  },
};

function sanitizeProductWarrantyNotes<T extends Product | undefined>(doc: T): T {
  if (!doc) return doc;
  const copy = { ...doc } as Product;
  if (copy.warranty && typeof copy.warranty === 'object') {
    const nextWarranty = { ...copy.warranty };
    delete nextWarranty.internalNotes;
    copy.warranty = nextWarranty;
  }
  if (Array.isArray(copy.variants)) {
    copy.variants = copy.variants.map((v) => {
      if (v?.warranty && typeof v.warranty === 'object') {
        const nextVWarranty = { ...v.warranty };
        delete nextVWarranty.internalNotes;
        return { ...v, warranty: nextVWarranty };
      }
      return v;
    });
  }
  return copy as T;
}

async function resolveProductAndVariant(id: string): Promise<{
  product: Product | undefined;
  variantId?: string;
  customTitle?: string;
  customDesc?: string;
  canonicalSlug: string;
}> {
  const alias = NEMO_ALIASES[id.toLowerCase()];
  const targetLookupId = alias ? alias.parentId : id;

  // Query MongoDB first so live variant stock, active toggles, and pricing updates reflect immediately
  try {
    const mongoDoc = await resolveAuthoritativeProduct(targetLookupId, { lean: true });
    if (mongoDoc) {
      const sanitized = sanitizeProductWarrantyNotes(mongoDoc as unknown as Product);
      if (alias) {
        return {
          product: sanitized,
          variantId: alias.variantId,
          customTitle: alias.title,
          customDesc: alias.metaDesc,
          canonicalSlug: id.toLowerCase(),
        };
      }
      return {
        product: sanitized,
        canonicalSlug: mongoDoc.slug || mongoDoc.id,
      };
    }
  } catch (err) {
    console.warn('MongoDB product resolution fallback notice:', err);
  }

  if (alias) {
    const parent = PRODUCTS.find((p) => p.id === alias.parentId);
    return {
      product: parent,
      variantId: alias.variantId,
      customTitle: alias.title,
      customDesc: alias.metaDesc,
      canonicalSlug: id.toLowerCase(),
    };
  }

  const directProduct = PRODUCTS.find((p) => p.id === id || (p as any).slug === id);
  if (directProduct) {
    return {
      product: directProduct,
      canonicalSlug: (directProduct as any).slug || directProduct.id,
    };
  }

  return {
    product: undefined,
    canonicalSlug: id,
  };
}

export async function generateStaticParams() {
  const baseParams = PRODUCTS.map((p) => ({ id: p.id }));
  const aliasParams = Object.keys(NEMO_ALIASES).map((id) => ({ id }));
  return [...baseParams, ...aliasParams];
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  const { product, customTitle, customDesc, canonicalSlug } =
    await resolveProductAndVariant(id);

  if (!product) return {};

  const seoData = CATALOG_SEO_MAP[product.id];

  const title =
    product.seoTitle ||
    customTitle ||
    (seoData ? seoData.seoTitle : `${product.name} — ${product.categoryLabel || 'Marine Equipment'}`);
  const description =
    product.seoDescription ||
    customDesc ||
    (seoData
      ? seoData.metaDescription
      : `${product.shortDesc} Inquire directly for verified specifications, tank pairing, and live dispatch at Marine Creatures.`);

  const canonicalUrl =
    product.canonicalOverride ||
    `${SITE_CONFIG.url}/marketplace/${canonicalSlug}`;
  const primaryImage =
    product.images?.[0] && product.images[0].startsWith('http')
      ? product.images[0]
      : `${SITE_CONFIG.url}${product.images?.[0] || '/og-image.jpg'}`;

  const imageAlt = seoData ? seoData.imageAlt : product.name;

  return {
    title,
    description,
    robots: {
      index: !product.noIndex && !product.isArchived,
      follow: true,
    },
    alternates: {
      canonical: canonicalUrl,
    },
    openGraph: {
      title,
      description,
      url: canonicalUrl,
      siteName: SITE_CONFIG.name,
      locale: 'en_IN',
      type: 'website',
      images: [
        {
          url: primaryImage,
          width: 1200,
          height: 800,
          alt: imageAlt,
        },
      ],
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
      images: [primaryImage],
    },
  };
}

export default async function ProductDetailPage({ params, searchParams }: Props) {
  const { id } = await params;
  const resolvedSearchParams = searchParams ? await searchParams : undefined;
  const { product, variantId, customTitle, canonicalSlug } =
    await resolveProductAndVariant(id);

  if (!product) notFound();

  const effectiveVariantId = variantId || resolvedSearchParams?.variant;
  const canonicalUrl = `${SITE_CONFIG.url}/marketplace/${canonicalSlug}`;
  const seoData = CATALOG_SEO_MAP[product.id];

  // Deterministic Explainable Product Recommendations (REO Engine)
  const explainableRecs = getExplainableRecommendations(product.id, 4);
  const relatedProducts = explainableRecs.map((r) => r.product);
  const relatedUrls = relatedProducts.map((p) => `/marketplace/${p.id}`);

  // Structured Data (Product + Breadcrumbs + Machine-Readable Compatibility Graph)
  const productJsonLd = generateProductJsonLd(product, canonicalUrl, effectiveVariantId, relatedUrls);

  const breadcrumbs = [
    { name: 'Home', url: '/' },
    { name: 'Marketplace', url: '/marketplace' },
  ];

  if (product.category === 'lighting-tech') {
    breadcrumbs.push({
      name: 'Aquarium Lighting',
      url: '/marketplace/lighting',
    });
  } else if (product.categoryLabel) {
    breadcrumbs.push({
      name: product.categoryLabel,
      url: `/marketplace?category=${product.category}`,
    });
  }

  breadcrumbs.push({
    name: customTitle || product.name,
    url: `/marketplace/${canonicalSlug}`,
  });

  const breadcrumbJsonLd = generateBreadcrumbJsonLd(breadcrumbs);

  const serviceConnection = seoData?.serviceLink
    ? { link: seoData.serviceLink, text: seoData.serviceText }
    : undefined;

  return (
    <>
      {/* 1. Server-Rendered JSON-LD Structured Data */}
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(productJsonLd) }}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(breadcrumbJsonLd) }}
      />

      {/* 2. Visual Breadcrumbs (Server-Rendered for Crawlability & UX) */}
      <nav
        aria-label="Breadcrumb"
        className="container-max pt-24 sm:pt-28 pb-2 text-xs text-slate-400 flex items-center gap-2 flex-wrap"
      >
        {breadcrumbs.map((crumb, index) => (
          <span key={crumb.url} className="flex items-center gap-2">
            {index < breadcrumbs.length - 1 ? (
              <>
                <Link
                  href={crumb.url}
                  className="hover:text-cyan-400 transition-colors"
                >
                  {crumb.name}
                </Link>
                <span className="opacity-40">/</span>
              </>
            ) : (
              <span
                className="text-cyan-400 font-medium truncate max-w-[280px] sm:max-w-none"
                aria-current="page"
              >
                {crumb.name}
              </span>
            )}
          </span>
        ))}
      </nav>

      {/* 3. Client Interactive Experience (Prerendered via SSR/SSG with full semantic content) */}
      <ProductDetailView
        product={product}
        relatedProducts={relatedProducts}
        initialVariantId={effectiveVariantId}
        imageAlt={seoData?.imageAlt}
        serviceConnection={serviceConnection}
      />
    </>
  );
}
