import type { Prisma } from '@prisma/client';

type StockWriter = Pick<Prisma.TransactionClient, 'product' | 'productVariant'>;

// Product.stock, Product.price, and Product.sku are a denormalised copy of the default variant. They
// exist for listings and older readers. Copy the absolute values from the variant row after every
// change to the variant. Applying deltas to the copy is what let it drift from the variant, and a
// delta can take it below zero.
//
// A product with no default variant is left unchanged, so that a broken product does not have its
// stock silently reset to zero.
export async function syncProductFromDefaultVariant(writer: StockWriter, productId: string) {
  const defaultVariant = await writer.productVariant.findFirst({
    where: { productId, isDefault: true },
    select: { stock: true, price: true, sku: true },
  });
  if (!defaultVariant) return;
  await writer.product.update({
    where: { id: productId },
    data: { stock: defaultVariant.stock, price: defaultVariant.price, sku: defaultVariant.sku },
  });
}
