import { Router } from 'express';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { DEFAULT_DELIVERY_FEE } from '../lib/currency.js';
import { prisma } from '../lib/db.js';
import { asyncHandler, HttpError } from '../lib/errors.js';
import { parseQuery } from '../lib/validation.js';

const router = Router();
const listQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  category: z.string().trim().max(80).optional(),
  minPrice: z.coerce.number().nonnegative().optional(),
  maxPrice: z.coerce.number().nonnegative().optional(),
  sort: z.enum(['newest', 'price-asc', 'price-desc', 'name']).default('newest'),
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().min(1).max(60).default(24),
});

const categorySlugGroups: Record<string, string[]> = {
  'fruits-vegetables': ['fruits-vegetables', 'fresh-produce'],
  'food-groceries': ['food-groceries', 'rice-and-grains', 'cooking-oils', 'cereal', 'bakery', 'frozen-foods'],
  beverages: ['beverages'],
  'snacks-confectionery': ['snacks-confectionery', 'snacks'],
  'dairy-eggs': ['dairy-eggs', 'dairy'],
  'personal-care': ['personal-care'],
  'household-cleaning': ['household-cleaning', 'household'],
  'baby-products': ['baby-products'],
};

type PublicVariantSource = {
  id: string;
  name: string;
  quantity: Prisma.Decimal;
  unit: string;
  sku: string;
  price: Prisma.Decimal;
  stock: number;
  isActive: boolean;
  isDefault: boolean;
};

type CatalogProductSource = {
  id: string;
  name: string;
  brand: string | null;
  slug: string;
  description: string;
  sku: string;
  price: Prisma.Decimal;
  compareAtPrice: Prisma.Decimal | null;
  stock: number;
  imageStatus: string;
  imageUrl: string;
  thumbnailUrl: string | null;
  altText: string;
  attribution: string | null;
  sourcePageUrl: string | null;
  category?: { id: string; name: string; slug: string } | null;
  variants?: PublicVariantSource[];
  productImages?: Array<{ id: string; imageUrl: string; altText: string; isPrimary: boolean; order: number }>;
};

function publicVariant(variant: PublicVariantSource) {
  return {
    id: variant.id,
    name: variant.name,
    quantity: variant.quantity.toString(),
    unit: variant.unit,
    sku: variant.sku,
    price: variant.price.toString(),
    stock: variant.stock,
    isActive: variant.isActive,
    isDefault: variant.isDefault,
  };
}

// Explicit public shape: only the fields the storefront renders. Image provenance and operations
// fields (cloudinaryPublicId, imageSource, license, reviewedAt, timestamps) stay internal.
// attribution and sourcePageUrl remain public because they are the credit a reuse licence requires.
function productJson(product: CatalogProductSource) {
  const imageIsApproved = product.imageStatus === 'APPROVED';
  const variants = product.variants?.map(publicVariant);
  const defaultVariant = variants?.find((variant) => variant.isDefault && variant.isActive);
  return {
    id: product.id,
    name: product.name,
    brand: product.brand,
    slug: product.slug,
    description: product.description,
    sku: defaultVariant?.sku ?? product.sku,
    price: (defaultVariant?.price ?? product.price.toString()),
    compareAtPrice: product.compareAtPrice?.toString() ?? null,
    stock: defaultVariant ? defaultVariant.stock : product.stock,
    imageStatus: product.imageStatus,
    imageUrl: imageIsApproved ? product.imageUrl : '/api/v1/assets/product/placeholder.svg',
    thumbnailUrl: imageIsApproved ? product.thumbnailUrl : '/api/v1/assets/product/placeholder.svg',
    altText: imageIsApproved ? product.altText : `${product.name}; approved product image needed`,
    attribution: product.attribution,
    sourcePageUrl: product.sourcePageUrl,
    category: product.category ?? { id: '', name: 'Uncategorized', slug: '' },
    ...(variants ? { variants } : {}),
    ...(product.productImages ? {
      productImages: product.productImages.map((image) => ({
        id: image.id,
        imageUrl: imageIsApproved ? image.imageUrl : '/api/v1/assets/product/placeholder.svg',
        altText: imageIsApproved ? image.altText : `${product.name}; approved product image needed`,
        isPrimary: image.isPrimary,
        order: image.order,
      })),
    } : {}),
  };
}

router.get('/categories', asyncHandler(async (_req, res) => {
  const categories = await prisma.category.findMany({
    where: { active: true },
    select: { id: true, name: true, slug: true, description: true, imageUrl: true },
    orderBy: { name: 'asc' },
  });
  res.json({ data: { categories } });
}));

router.get('/products', asyncHandler(async (req, res) => {
  const query = parseQuery(listQuerySchema, req);
  const categorySlugs = query.category
    ? categorySlugGroups[query.category] ?? [query.category]
    : undefined;
  const where = {
    isActive: true,
    ...(query.q ? { OR: [{ name: { contains: query.q } }, { brand: { contains: query.q } }, { description: { contains: query.q } }, { sku: { contains: query.q } }] } : {}),
    ...(categorySlugs ? { category: { slug: { in: categorySlugs } } } : {}),
    ...(query.minPrice !== undefined || query.maxPrice !== undefined ? {
      variants: {
        some: {
          isActive: true,
          price: {
            ...(query.minPrice !== undefined ? { gte: query.minPrice } : {}),
            ...(query.maxPrice !== undefined ? { lte: query.maxPrice } : {}),
          },
        },
      },
    } : {}),
  };
  const primarySort = query.sort === 'price-asc' ? { price: 'asc' as const }
    : query.sort === 'price-desc' ? { price: 'desc' as const }
      : query.sort === 'name' ? { name: 'asc' as const }
        : { createdAt: 'desc' as const };
  // id is a unique tiebreaker. Without it, rows with equal sort keys can come back in a different
  // order for each page request, so pages repeat or skip products.
  const orderBy = [primarySort, { id: 'asc' as const }];

  const [products, total] = await Promise.all([
    prisma.product.findMany({
      where,
      include: {
        category: { select: { id: true, name: true, slug: true } },
        variants: { where: { isActive: true }, orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }] },
      },
      orderBy,
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    }),
    prisma.product.count({ where }),
  ]);
  res.json({
    data: {
      products: products.map(productJson),
      pagination: { page: query.page, limit: query.limit, total, pages: Math.ceil(total / query.limit) },
    },
  });
}));

router.get('/products/slug/:slug', asyncHandler(async (req, res) => {
  const slug = Array.isArray(req.params.slug) ? req.params.slug[0] ?? '' : req.params.slug ?? '';
  const product = await prisma.product.findFirst({
    where: { slug, isActive: true },
    include: {
      category: { select: { id: true, name: true, slug: true } },
      productImages: { orderBy: { order: 'asc' } },
      variants: { where: { isActive: true }, orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }] },
    },
  });
  if (!product) throw new HttpError(404, 'Product not found.', 'PRODUCT_NOT_FOUND');
  res.json({ data: { product: productJson(product) } });
}));

router.get('/products/:id', asyncHandler(async (req, res) => {
  const productId = Array.isArray(req.params.id) ? req.params.id[0] ?? '' : req.params.id ?? '';
  const product = await prisma.product.findFirst({
    where: { id: productId, isActive: true },
    include: {
      category: { select: { id: true, name: true, slug: true } },
      variants: { where: { isActive: true }, orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }] },
    },
  });
  if (!product) throw new HttpError(404, 'Product not found.', 'PRODUCT_NOT_FOUND');
  res.json({ data: { product: productJson(product) } });
}));

// Commercial settings the storefront displays. The order total is computed on the server from the same
// values, so the client reads them here instead of keeping its own copy that could drift.
router.get('/store/config', asyncHandler(async (_req, res) => {
  res.json({ data: { currency: 'SLE', deliveryFee: DEFAULT_DELIVERY_FEE } });
}));

export default router;
