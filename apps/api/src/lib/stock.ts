import type { Prisma } from '@prisma/client';

type StockWriter = Pick<Prisma.TransactionClient, 'product' | 'productVariant'>;

// Product.stock and Product.price are a denormalised copy of the default variant. They exist for
// listings and older readers. Copy the absolute values from the variant row after every change to
// the variant. Applying deltas to the copy is what let it drift from the variant, and a delta can
// take it below zero.
export async function syncProductFromDefaultVariant(writer: StockWriter, productId: string) {
  const defaultVariant = await writer.productVariant.findFirst({
    where: { productId, isDefault: true },
    select: { stock: true, price: true },
  });
  await writer.product.update({
    where: { id: productId },
    data: defaultVariant
      ? { stock: defaultVariant.stock, price: defaultVariant.price }
      : { stock: 0 },
  });
}
