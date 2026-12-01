export function formatVariantPackageSize(name: string, quantity: string, unit: string): string {
  const normalizedName = name.trim().replace(/\s+/g, '').toLowerCase();
  const normalizedSize = `${quantity}${unit}`.replace(/\s+/g, '').toLowerCase();
  return normalizedName === normalizedSize ? name : `${name} · ${quantity} ${unit}`;
}
