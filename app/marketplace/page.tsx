import { PRODUCTS, Product } from '@/lib/data/products';
import { connectToDatabase } from '@/lib/mongodb';
import { ProductModel } from '@/models/Product';
import { MarketplaceClient } from '@/components/marketplace/MarketplaceClient';

interface MarketplacePageProps {
  searchParams?: Promise<{ section?: string; category?: string; q?: string; search?: string }>;
}

export default async function MarketplacePage({ searchParams }: MarketplacePageProps) {
  const params = searchParams ? await searchParams : undefined;
  const section = params?.section;
  const category = params?.category;
  const q = params?.q || params?.search;

  // Resolve authoritative products for initial HTML SSR
  let allProducts: Product[] = [...PRODUCTS];
  try {
    await connectToDatabase();
    const dbDocs = await ProductModel.find({}).lean();
    if (dbDocs && Array.isArray(dbDocs) && dbDocs.length > 0) {
      const productMap = new Map<string, Product>();
      allProducts.forEach((p) => productMap.set(p.id, p));
      dbDocs.forEach((doc: any) => {
        if (doc.id) {
          const plainDoc = JSON.parse(JSON.stringify(doc));
          productMap.set(doc.id, plainDoc);
        }
      });
      allProducts = Array.from(productMap.values());
    }
  } catch (err) {
    // Graceful fallback to static PRODUCTS
  }

  return (
    <MarketplaceClient
      initialProducts={allProducts}
      initialSection={section}
      initialCategory={category}
      initialQuery={q}
    />
  );
}
