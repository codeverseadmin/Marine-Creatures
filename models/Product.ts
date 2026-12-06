import mongoose, { Schema, Document, Model } from 'mongoose';

export interface IProductWarranty {
  enabled: boolean;
  provider?: 'manufacturer' | 'seller';
  durationValue?: number;
  durationUnit?: 'days' | 'months' | 'years';
  terms?: string;
  internalNotes?: string;
}

export interface IProductDocument extends Document {
  id: string;
  slug?: string;
  name: string;
  scientificName?: string;
  brand?: string;
  itemType?: 'live' | 'dry';
  category: string;
  categoryLabel: string;
  price: number;
  compareAtPrice?: number;
  originalPrice?: number;
  rating?: number;
  reviewsCount?: number;
  badge?: string;
  inStock: boolean;
  stockCount: number;
  images: string[];
  videos?: string[];
  media?: Array<{
    id: string;
    type: 'image' | 'video';
    url: string;
    thumbnail?: string;
    title?: string;
  }>;
  shortDesc: string;
  description: string;
  deliveryInfo?: {
    estimatedDays: string;
    shippingMethod: string;
    guaranteeText: string;
  };
  careGuide?: {
    temperature: string;
    salinity: string;
    ph: string;
    diet?: string;
    temperament?: string;
    minimumTankSize?: string;
    reefSafe?: boolean;
    careLevel?: string;
  };
  hsnCode?: string;
  priceOnRequest?: boolean;
  availabilityStatus?: 'AVAILABLE' | 'LIMITED' | 'ON REQUEST' | 'QUARANTINED' | 'OUT OF STOCK';
  availabilityNote?: string;
  isQuarantined?: boolean;
  rarity?: string;
  feedingCondition?: string;
  origin?: string;
  hasVariants?: boolean;
  variants?: Array<{
    id: string;
    name: string;
    sku?: string;
    price?: number;
    priceType?: 'standard' | 'por';
    priceOnRequest?: boolean;
    stock?: number;
    inStock?: boolean;
    isActive?: boolean;
    image?: string;
    specs?: Record<string, string>;
    warranty?: IProductWarranty;
  }>;
  warranty?: IProductWarranty;
  imageStatus?: 'VERIFIED' | 'NEEDS_LICENSE_REVIEW' | 'NEEDS_MEDIA_ASSET';
  researchStatus?: 'READY' | 'NEEDS_REVIEW' | 'RESEARCH_UNCERTAIN';
  researchSources?: Array<{
    sourceName: string;
    sourceUrl: string;
    sourceType: string;
    accessedAt: string;
  }>;
  isArchived?: boolean;
  archivedAt?: Date;
  sku?: string;
  seoTitle?: string;
  seoDescription?: string;
  canonicalOverride?: string;
  ogTitle?: string;
  ogDescription?: string;
  ogImage?: string;
  noIndex?: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const ProductSchema = new Schema<IProductDocument>(
  {
    id: { type: String, required: true, unique: true, index: true },
    slug: { type: String, index: true, sparse: true },
    sku: { type: String, index: true },
    name: { type: String, required: true },
    scientificName: { type: String },
    brand: { type: String, default: 'Marine Creatures' },
    itemType: { type: String, enum: ['live', 'dry'], default: 'dry' },
    category: { type: String, required: true, index: true },
    categoryLabel: { type: String, required: true },
    price: { type: Number, required: true },
    compareAtPrice: { type: Number },
    originalPrice: { type: Number },
    rating: { type: Number },
    reviewsCount: { type: Number, default: 0 },
    badge: { type: String },
    inStock: { type: Boolean, default: true },
    stockCount: { type: Number, default: 10 },
    images: { type: [String], default: [] },
    videos: { type: [String], default: [] },
    media: [
      {
        id: String,
        type: { type: String, enum: ['image', 'video'] },
        url: String,
        thumbnail: String,
        title: String,
      },
    ],
    shortDesc: { type: String, default: '' },
    description: { type: String, default: '' },
    deliveryInfo: {
      estimatedDays: { type: String, default: '1-2 Days' },
      shippingMethod: { type: String, default: 'Live Air Cargo Express' },
      guaranteeText: { type: String, default: '100% DOA Live Arrival Guaranteed' },
    },
    careGuide: {
      temperature: String,
      salinity: String,
      ph: String,
      diet: String,
      temperament: String,
      minimumTankSize: String,
      reefSafe: Boolean,
      careLevel: String,
    },
    hsnCode: { type: String, default: '01062000' },
    priceOnRequest: { type: Boolean, default: false },
    availabilityStatus: { type: String, default: 'AVAILABLE' },
    availabilityNote: { type: String },
    isQuarantined: { type: Boolean, default: false },
    rarity: { type: String },
    feedingCondition: { type: String },
    origin: { type: String },
    hasVariants: { type: Boolean },
    variants: [
      {
        id: { type: String, required: true },
        name: { type: String, required: true },
        sku: { type: String, trim: true, index: { sparse: true } },
        price: Number,
        priceType: { type: String, enum: ['standard', 'por'] },
        priceOnRequest: Boolean,
        stock: { type: Number, min: 0 },
        isActive: { type: Boolean, default: true },
        image: String,
        specs: Schema.Types.Mixed,
        inStock: Boolean,
        warranty: {
          type: new Schema(
            {
              enabled: { type: Boolean },
              provider: { type: String, enum: ['manufacturer', 'seller'] },
              durationValue: { type: Number },
              durationUnit: { type: String, enum: ['days', 'months', 'years'] },
              terms: { type: String },
              internalNotes: { type: String },
            },
            { _id: false }
          ),
          required: false,
        },
      },
    ],
    warranty: {
      enabled: { type: Boolean, default: false },
      provider: { type: String, enum: ['manufacturer', 'seller'], default: 'manufacturer' },
      durationValue: { type: Number, default: 1 },
      durationUnit: { type: String, enum: ['days', 'months', 'years'], default: 'years' },
      terms: { type: String, default: '' },
      internalNotes: { type: String, default: '' },
    },
    imageStatus: { type: String, default: 'VERIFIED' },
    researchStatus: { type: String, default: 'READY' },
    researchSources: [
      {
        sourceName: String,
        sourceUrl: String,
        sourceType: String,
        accessedAt: String,
      },
    ],
    isArchived: { type: Boolean, default: false, index: true },
    archivedAt: { type: Date },
    seoTitle: { type: String },
    seoDescription: { type: String },
    canonicalOverride: { type: String },
    ogTitle: { type: String },
    ogDescription: { type: String },
    ogImage: { type: String },
    noIndex: { type: Boolean, default: false },
  },
  {
    timestamps: true,
  }
);

export const ProductModel: Model<IProductDocument> =
  mongoose.models.Product || mongoose.model<IProductDocument>('Product', ProductSchema);
