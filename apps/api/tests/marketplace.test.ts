import assert from 'node:assert/strict';
import { after, afterEach, before, test } from 'node:test';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import bcrypt from 'bcryptjs';
import { createHmac } from 'node:crypto';
import { Prisma } from '@prisma/client';

process.env.DATABASE_URL = 'postgresql://test:test@127.0.0.1:5432/monoprix_test?sslmode=require';
process.env.DIRECT_URL = process.env.DATABASE_URL;
process.env.JWT_SECRET = 'monoprix-test-secret-that-is-long-enough';
process.env.NODE_ENV = 'test';
process.env.CLIENT_URL = 'http://localhost:5173';
process.env.CLOUDINARY_CLOUD_NAME = 'test-cloud';
process.env.CLOUDINARY_API_KEY = 'test-api-key';
process.env.CLOUDINARY_API_SECRET = 'test-api-secret';
process.env.ENABLE_MOCK_PAYMENTS = 'true';
process.env.MONIME_ACCESS_TOKEN = 'mon_test_isolated_unit_test_token';
process.env.MONIME_SPACE_ID = 'spc-isolated-test-space';
process.env.MONIME_WEBHOOK_SECRET = 'monime-webhook-secret-isolated-test-value-123456';

const [{ default: app }, { prisma }, { signToken, hasPermission, permissions }, { createOrder, updateOrderStatus }] = await Promise.all([
  import('../src/app.js'),
  import('../src/lib/db.js'),
  import('../src/lib/auth.js'),
  import('../src/services/order-service.js'),
]);
const { DEFAULT_DELIVERY_FEE, formatSLE } = await import('../src/lib/currency.js');
const { validateImageSignature } = await import('../src/lib/image-upload.js');
const { emailProvider } = await import('../src/services/notifications.js');
const { sleToMinorUnits, verifyMonimeWebhookSignature } = await import('../src/services/monime.js');
const { assertSafeDemoSeedTarget } = await import('../src/lib/demo-seed-safety.js');
const { assertIsolatedTestDatabase } = await import('../src/lib/test-database-safety.js');

const testUser = {
  id: 'user-test-1',
  name: 'Test Customer',
  email: 'customer@example.test',
  role: 'CUSTOMER',
  phone: null,
};

const restorers: Array<() => void> = [];
const httpFetch = globalThis.fetch.bind(globalThis);
let server: Server;
let originUrl: string;
let baseUrl: string;

function stub(target: object, method: string, implementation: (...args: unknown[]) => unknown) {
  const original = Object.getOwnPropertyDescriptor(target, method);
  Object.defineProperty(target, method, { configurable: true, writable: true, value: implementation });
  restorers.push(() => {
    if (original) Object.defineProperty(target, method, original);
    else Reflect.deleteProperty(target, method);
  });
}

function cookieFor(role: 'CUSTOMER' | 'ADMIN' | 'STAFF' = 'CUSTOMER') {
  return `monoprix_token=${signToken({
    userId: testUser.id,
    email: testUser.email,
    role,
  })}`;
}

function monimeSignature(rawBody: string, timestamp = Math.floor(Date.now() / 1000)) {
  const signature = createHmac('sha256', process.env.MONIME_WEBHOOK_SECRET!)
    .update(`${timestamp}_${rawBody}`)
    .digest('base64');
  return `t=${timestamp},v1=${signature}`;
}

before(async () => {
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address() as AddressInfo;
  originUrl = `http://127.0.0.1:${address.port}`;
  baseUrl = `${originUrl}/api/v1`;
});

after(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});

afterEach(() => {
  while (restorers.length) restorers.pop()!();
});

test('registration hashes passwords, assigns customer role, and exposes the session user', async () => {
  const passwordHash = await bcrypt.hash('correct-horse-battery', 4);
  let createdData: Record<string, unknown> | undefined;
  stub(prisma.user, 'create', async (argument) => {
    createdData = (argument as { data: Record<string, unknown> }).data;
    return testUser;
  });
  stub(prisma.user, 'findUnique', async () => ({ ...testUser, isActive: true }));

  const response = await fetch(`${baseUrl}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: testUser.name,
      email: testUser.email,
      password: 'correct-horse-battery',
      role: 'ADMIN',
    }),
  });

  assert.equal(response.status, 201);
  assert.match(response.headers.get('set-cookie') ?? '', /monoprix_token=.*HttpOnly/i);
  assert.equal(createdData?.role, 'CUSTOMER');
  assert.equal(createdData?.email, testUser.email);
  assert.equal(await bcrypt.compare('correct-horse-battery', String(createdData?.passwordHash)), true);
  assert.notEqual(createdData?.passwordHash, 'correct-horse-battery');
  assert.equal(bcrypt.getRounds(String(createdData?.passwordHash)), 12);
  assert.match(response.headers.get('set-cookie') ?? '', /SameSite=Lax/i);
  assert.match(response.headers.get('set-cookie') ?? '', /Max-Age=86400/i);

  const me = await fetch(`${baseUrl}/auth/me`, {
    headers: { Cookie: response.headers.get('set-cookie')!.split(';')[0] },
  });
  assert.equal(me.status, 200);
  assert.deepEqual((await me.json() as { data: { user: unknown } }).data.user, testUser);
});

test('login accepts a correct password and rejects invalid credentials', async () => {
  const passwordHash = await bcrypt.hash('correct-horse-battery', 4);
  stub(prisma.user, 'findUnique', async () => ({ ...testUser, passwordHash, isActive: true }));

  const invalid = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: testUser.email, password: 'wrong-password' }),
  });
  assert.equal(invalid.status, 401);

  const valid = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: testUser.email, password: 'correct-horse-battery' }),
  });
  assert.equal(valid.status, 200);
  assert.match(valid.headers.get('set-cookie') ?? '', /monoprix_token=.*HttpOnly/i);
  assert.equal((await valid.json() as { data: { user: { role: string } } }).data.user.role, 'CUSTOMER');
});

test('admin endpoints reject anonymous and customer sessions', async () => {
  stub(prisma.user, 'findUnique', async () => ({ ...testUser, isActive: true }));

  const anonymous = await fetch(`${baseUrl}/admin/dashboard`);
  assert.equal(anonymous.status, 401);

  const customer = await fetch(`${baseUrl}/admin/dashboard`, {
    headers: { Cookie: cookieFor('CUSTOMER') },
  });

  test('inactive accounts cannot use existing session cookies', async () => {
    stub(prisma.user, 'findUnique', async () => ({ ...testUser, isActive: false }));
    const response = await fetch(`${baseUrl}/cart`, {
      headers: { Cookie: cookieFor() },
    });
    assert.equal(response.status, 401);
  });

  test('unsafe cross-origin state-changing requests are rejected', async () => {
    const response = await fetch(`${baseUrl}/auth/logout`, {
      method: 'POST',
      headers: { Origin: 'https://attacker.example' },
    });
    assert.equal(response.status, 403);
  });

  test('demo seed refuses production, remote databases, and missing explicit confirmations', () => {
    const base = {
      NODE_ENV: 'development',
      ALLOW_DEMO_SEED: 'true',
      DEMO_SEED_PASSWORD: 'local-only-password-123',
      DATABASE_URL: 'postgresql://test:test@localhost:5432/monoprix_test',
    };
    assert.doesNotThrow(() => assertSafeDemoSeedTarget(base, ['--confirm-demo-seed']));
    assert.throws(() => assertSafeDemoSeedTarget({ ...base, NODE_ENV: 'production' }, ['--confirm-demo-seed']), /disabled/);
    assert.throws(() => assertSafeDemoSeedTarget(base, []), /confirm-demo-seed/);
    assert.throws(() => assertSafeDemoSeedTarget({
      ...base,
      DATABASE_URL: 'postgresql://test:test@project.supabase.co:5432/postgres',
    }, ['--confirm-demo-seed']), /local database/);
  });

  test('test database guard permits only a separate schema on the existing Supabase project', () => {
    const environment = {
      DATABASE_URL: 'postgresql://postgres.projectref123:secret@aws-0-region.pooler.supabase.com:6543/postgres?schema=public&pgbouncer=true',
      DIRECT_URL: 'postgresql://postgres.projectref123:secret@db.projectref123.supabase.co:5432/postgres?schema=public',
      TEST_DATABASE_URL: 'postgresql://postgres.projectref123:secret@aws-0-region.pooler.supabase.com:6543/postgres?schema=marketplace_test&pgbouncer=true',
      TEST_DIRECT_URL: 'postgresql://postgres.projectref123:secret@db.projectref123.supabase.co:5432/postgres?schema=marketplace_test',
    };
    assert.equal(assertIsolatedTestDatabase(environment).schema, 'marketplace_test');
    assert.throws(() => assertIsolatedTestDatabase({
      ...environment,
      TEST_DATABASE_URL: environment.DATABASE_URL,
      TEST_DIRECT_URL: environment.DIRECT_URL,
    }), /production database schema/);
  });
  assert.equal(customer.status, 403);
});

test('role permission matrix grants operational access to staff and admin-only controls to administrators', () => {
  const staffPermissions = [
    'dashboard:read',
    'catalog:read',
    'catalog:write',
    'categories:read',
    'orders:read',
    'orders:update',
    'inventory:read',
    'inventory:manage',
    'media:manage',
  ] as const;
  for (const permission of staffPermissions) assert.equal(hasPermission('STAFF', permission), true);
  for (const permission of permissions) assert.equal(hasPermission('ADMIN', permission), true);
  for (const permission of ['catalog:archive', 'categories:manage', 'orders:cancel', 'refunds:authorize', 'users:manage', 'audit:read', 'settings:manage'] as const) {
    assert.equal(hasPermission('STAFF', permission), false);
  }
});

test('an ADMIN account can access the Operations dashboard API', async () => {
  stub(prisma.user, 'findUnique', async () => ({ ...testUser, role: 'ADMIN', isActive: true }));
  stub(prisma.order, 'count', async () => 0);
  stub(prisma.order, 'aggregate', async () => ({ _sum: { total: null } }));
  stub(prisma.product, 'findMany', async () => []);
  stub(prisma.productVariant, 'findMany', async () => []);
  stub(prisma.order, 'findMany', async () => []);

  const response = await fetch(`${baseUrl}/admin/dashboard`, {
    headers: { Cookie: cookieFor('ADMIN') },
  });

  assert.equal(response.status, 200);
  const result = await response.json() as { data: { demoDataLabel: string } };
  assert.equal(result.data.demoDataLabel, 'Live figures from the marketplace database');
});

test('Monime SLE amounts convert exactly to minor units and reject excess precision', () => {
  assert.equal(sleToMinorUnits('20251.00'), 2025100);
  assert.equal(sleToMinorUnits('0.05'), 5);
  assert.throws(() => sleToMinorUnits('10.005'), /two decimal places/);
});

test('Sierra Leone monetary values follow the NLe standard and default delivery fee', () => {
  assert.equal(DEFAULT_DELIVERY_FEE, '50.00');
  assert.equal(formatSLE('50.00'), 'NLe 50.00');
  assert.equal(formatSLE(250), 'NLe 250.00');
});

test('Monime webhook signatures require raw-body HMAC and a fresh timestamp', () => {
  const body = '{"event":"test"}';
  const signature = monimeSignature(body);
  assert.equal(verifyMonimeWebhookSignature(Buffer.from(body), signature, process.env.MONIME_WEBHOOK_SECRET!), true);
  assert.equal(verifyMonimeWebhookSignature(Buffer.from(`${body} `), signature, process.env.MONIME_WEBHOOK_SECRET!), false);
  assert.equal(verifyMonimeWebhookSignature(
    Buffer.from(body),
    monimeSignature(body, Math.floor(Date.now() / 1000) - 301),
    process.env.MONIME_WEBHOOK_SECRET!,
  ), false);
});

test('product browsing filters inactive products and hides unapproved gallery images', async () => {
  let productFilter: unknown;
  stub(prisma.product, 'findMany', async (argument) => {
    productFilter = (argument as { where: unknown }).where;
    return [{
      id: 'product-test-1',
      name: 'Test Rice',
      slug: 'test-rice',
      price: '125.50',
      compareAtPrice: null,
      imageUrl: 'https://images.example.test/unreviewed.jpg',
      thumbnailUrl: 'https://images.example.test/unreviewed-thumb.jpg',
      altText: 'Unreviewed rice image',
      imageStatus: 'NEEDS_REVIEW',
      brand: 'Test Brand',
      productImages: [{
        id: 'image-test-1',
        imageUrl: 'https://images.example.test/unreviewed-gallery.jpg',
        altText: 'Unreviewed gallery image',
        isPrimary: true,
        order: 0,
      }],
      category: { id: 'category-test-1', name: 'Pantry', slug: 'pantry' },
    }];
  });
  stub(prisma.product, 'count', async () => 1);

  const response = await fetch(`${baseUrl}/products?page=1&limit=10`);
  assert.equal(response.status, 200);
  const result = await response.json() as {
    data: { products: Array<{ imageUrl: string; brand: string | null; productImages: Array<{ imageUrl: string }> }> };
  };
  assert.equal((productFilter as { isActive: boolean }).isActive, true);
  assert.equal(result.data.products[0].imageUrl, '/api/v1/assets/product/placeholder.svg');
  assert.equal(result.data.products[0].brand, 'Test Brand');
  assert.equal(result.data.products[0].productImages[0].imageUrl, '/api/v1/assets/product/placeholder.svg');
});

test('catalog product search includes brand matches', async () => {
  let productFilter: unknown;
  stub(prisma.product, 'findMany', async (argument) => {
    productFilter = (argument as { where: unknown }).where;
    return [];
  });
  stub(prisma.product, 'count', async () => 0);

  const response = await fetch(`${baseUrl}/products?q=Acme`);
  assert.equal(response.status, 200);
  const clauses = (productFilter as { OR: Array<Record<string, unknown>> }).OR;
  assert.ok(clauses.some((clause) => 'brand' in clause));
});

test('admin product search includes brand matches', async () => {
  let productFilter: unknown;
  stub(prisma.user, 'findUnique', async () => ({ ...testUser, role: 'ADMIN', isActive: true }));
  stub(prisma.product, 'findMany', async (argument) => {
    productFilter = (argument as { where: unknown }).where;
    return [];
  });
  const response = await fetch(`${baseUrl}/admin/products?q=Acme`, {
    headers: { Cookie: cookieFor('ADMIN') },
  });
  assert.equal(response.status, 200);
  const clauses = (productFilter as { OR: Array<Record<string, unknown>> }).OR;
  assert.ok(clauses.some((clause) => 'brand' in clause));
});

test('canonical category navigation filters matching existing catalogue categories', async () => {
  let productFilter: unknown;
  stub(prisma.product, 'findMany', async (argument) => {
    productFilter = (argument as { where: unknown }).where;
    return [];
  });
  stub(prisma.product, 'count', async () => 0);

  const response = await fetch(`${baseUrl}/products?category=food-groceries`);
  assert.equal(response.status, 200);
  assert.deepEqual(
    (productFilter as { category: { slug: { in: string[] } } }).category.slug.in,
    ['food-groceries', 'rice-and-grains', 'cooking-oils', 'cereal', 'bakery', 'frozen-foods'],
  );
});

test('cart writes require authentication and enforce current stock', async () => {
  const product = {
    id: 'product-test-1',
    name: 'Test Rice',
    brand: null as string | null,
    slug: 'test-rice',
    price: '125.50',
    stock: 2,
    imageUrl: 'https://images.example.test/rice.jpg',
    altText: 'Rice package',
    isActive: true,
    category: { name: 'Pantry' },
  };
  let cartItems: Array<Record<string, unknown>> = [];
  let writes = 0;
  const variant = {
    id: 'variant-test-1',
    productId: product.id,
    name: '1 kg',
    quantity: '1',
    unit: 'kg',
    sku: 'RICE-001-1KG',
    price: '125.50',
    stock: 2,
    isActive: true,
    isDefault: true,
  };
  stub(prisma.user, 'findUnique', async () => ({ ...testUser, isActive: true }));
  stub(prisma.product, 'findFirst', async () => product);
  stub(prisma.productVariant, 'findFirst', async () => variant);
  stub(prisma.cart, 'upsert', async () => ({
    id: 'cart-test-1',
    userId: testUser.id,
    items: cartItems,
  }));
  // Mirrors the database semantics: an increment applies only when the result stays within the bound.
  stub(prisma.cartItem, 'updateMany', async (argument) => {
    const { where, data } = argument as { where: { quantity: { lte: number } }; data: { quantity: { increment: number } } };
    const item = cartItems[0];
    if (!item || Number(item.quantity) > where.quantity.lte) return { count: 0 };
    item.quantity = Number(item.quantity) + data.quantity.increment;
    writes += 1;
    return { count: 1 };
  });
  stub(prisma.cartItem, 'findUnique', async () => cartItems[0] ?? null);
  stub(prisma.cartItem, 'create', async (argument) => {
    const data = (argument as { data: { productId: string; quantity: number } }).data;
    writes += 1;
    cartItems.push({
      id: 'cart-item-test-1',
      productId: data.productId,
      variantId: variant.id,
      quantity: data.quantity,
      product,
      variant,
    });
    return { id: 'cart-item-test-1' };
  });

  const unauthenticated = await fetch(`${baseUrl}/cart/items`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ productId: product.id, quantity: 1 }),
  });
  assert.equal(unauthenticated.status, 401);

  const overStock = await fetch(`${baseUrl}/cart/items`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookieFor() },
    body: JSON.stringify({ productId: product.id, quantity: 3 }),
  });
  assert.equal(overStock.status, 409);
  assert.equal(writes, 0);

  const accepted = await fetch(`${baseUrl}/cart/items`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookieFor() },
    body: JSON.stringify({ productId: product.id, quantity: 2 }),
  });
  assert.equal(accepted.status, 201);
  assert.equal(writes, 1);
  assert.equal((await accepted.json() as { data: { cart: { items: Array<{ quantity: number }> } } }).data.cart.items[0].quantity, 2);

  // The line is now at stock, so one more unit must be rejected without writing.
  const overLine = await fetch(`${baseUrl}/cart/items`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookieFor() },
    body: JSON.stringify({ productId: product.id, quantity: 1 }),
  });
  assert.equal(overLine.status, 409);
  assert.equal(writes, 1);
  assert.equal(cartItems[0].quantity, 2);
});

test('image validation matches JPEG, PNG, and WebP signatures to declared MIME types', () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0x00]);
  const webp = Buffer.from('RIFF0000WEBP', 'ascii');
  assert.doesNotThrow(() => validateImageSignature('image/png', png));
  assert.doesNotThrow(() => validateImageSignature('image/jpeg', jpeg));
  assert.doesNotThrow(() => validateImageSignature('image/webp', webp));
  assert.throws(() => validateImageSignature('image/png', Buffer.from('not a png')), { code: 'IMAGE_SIGNATURE_MISMATCH' });
  assert.throws(() => validateImageSignature('image/jpeg', png), { code: 'IMAGE_SIGNATURE_MISMATCH' });
});

test('Cloudinary upload proxy rejects customers, unapproved folders, and oversized files', async () => {
  stub(prisma.user, 'findUnique', async () => ({ ...testUser, isActive: true }));
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const form = (folder: string, file: Blob = new Blob([png], { type: 'image/png' })) => {
    const body = new FormData();
    body.append('file', file, 'image.png');
    body.append('folder', folder);
    return body;
  };

  const forbidden = await fetch(`${baseUrl}/admin/images/upload`, {
    method: 'POST',
    headers: { Cookie: cookieFor('CUSTOMER') },
    body: form('monoprix/products'),
  });
  assert.equal(forbidden.status, 403);

  stub(prisma.user, 'findUnique', async () => ({ ...testUser, role: 'ADMIN', isActive: true }));
  const invalidFolder = await fetch(`${baseUrl}/admin/images/upload`, {
    method: 'POST',
    headers: { Cookie: cookieFor('ADMIN') },
    body: form('arbitrary-folder'),
  });
  assert.equal(invalidFolder.status, 400);

  const oversized = await fetch(`${baseUrl}/admin/images/upload`, {
    method: 'POST',
    headers: { Cookie: cookieFor('ADMIN') },
    body: form('monoprix/products', new Blob([Buffer.alloc(10 * 1024 * 1024 + 1)], { type: 'image/png' })),
  });
  assert.equal(oversized.status, 413);
});

test('staff can create and edit products but cannot archive; administrators can archive', async () => {
  const staffUser = { ...testUser, role: 'STAFF', isActive: true };
  const adminUser = { ...testUser, role: 'ADMIN', isActive: true };
  const category = { id: 'category-test-1', name: 'Pantry', slug: 'pantry' };
  const product = {
    id: 'product-test-1',
    sku: 'RICE-001',
    name: 'Test Rice',
    slug: 'test-rice',
    price: '12.34',
    stock: 5,
    isActive: true,
    variants: [{
      id: 'variant-test-1',
      productId: 'product-test-1',
      sku: 'RICE-001',
      name: 'Standard',
      quantity: '1',
      unit: 'item',
      price: '12.34',
      stock: 5,
      isActive: true,
      isDefault: true,
    }],
  };
  let createdData: Record<string, unknown> | undefined;
  let updatedData: Record<string, unknown> | undefined;
  let mirrorData: Record<string, unknown> | undefined;
  const variantState: Record<string, unknown> = { ...product.variants[0] };
  const createdProducts: Record<string, unknown>[] = [];
  let archived = false;
  const inventoryMovements: Array<Record<string, unknown>> = [];
  const auditEntries: Array<Record<string, unknown>> = [];
  stub(prisma.user, 'findUnique', async () => staffUser);
  stub(prisma.category, 'findUnique', async () => category);
  stub(prisma.product, 'findUnique', async () => product);
  stub(prisma.product, 'create', async (argument) => {
    createdData = (argument as { data: Record<string, unknown> }).data;
    createdProducts.push(createdData);
    const variantsArg = (createdData?.variants as { create?: Array<Record<string, unknown>> })?.create ?? [];
    const createdVariants = variantsArg.map((v, i) => ({ id: `variant-${i}`, ...v }));
    return { ...product, ...createdData, variants: createdVariants, brand: createdData.brand ?? null };
  });
  stub(prisma.product, 'update', async (argument) => {
    const data = (argument as { data: Record<string, unknown> }).data;
    if (data.isActive === false) archived = true;
    else if ('stock' in data) mirrorData = data;
    else updatedData = data;
    return { ...product, ...data };
  });
  stub(prisma.productVariant, 'findMany', async () => [{ ...variantState }]);
  stub(prisma.productVariant, 'findFirst', async () => ({ ...variantState }));
  stub(prisma.productVariant, 'update', async (argument) => {
    Object.assign(variantState, (argument as { data: Record<string, unknown> }).data);
    return {};
  });
  stub(prisma.productVariant, 'updateMany', async (argument) => {
    Object.assign(variantState, (argument as { data: Record<string, unknown> }).data);
    return { count: 1 };
  });
  stub(prisma.inventoryMovement, 'create', async (argument) => {
    inventoryMovements.push(argument as Record<string, unknown>);
    return {};
  });
  stub(prisma.auditLog, 'create', async (argument) => {
    auditEntries.push(argument as Record<string, unknown>);
    return {};
  });
  stub(prisma, '$transaction', async (callback) => {
    assert.equal(typeof callback, 'function');
    return (callback as (transaction: typeof prisma) => Promise<unknown>)(prisma);
  });

  const headers = { 'Content-Type': 'application/json', Cookie: cookieFor('STAFF') };
  const created = await fetch(`${baseUrl}/admin/products`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      sku: 'RICE-001',
      name: 'Test Rice',
      brand: 'Monoprix Select',
      description: 'A test pantry product.',
      categoryId: category.id,
      price: '12.34',
      stock: 5,
      imageUrl: 'https://images.example.test/rice.jpg',
      altText: 'Bag of rice',
      imageSource: 'approved-upload',
      license: 'Approved internal demonstration image',
    }),
  });
  assert.equal(created.status, 201);
  assert.match(String(createdData?.slug), /^test-rice-/);
  assert.equal((createdData?.price as { toString(): string }).toString(), '12.34');
  assert.equal(createdData?.brand, 'Monoprix Select');
  assert.equal((await created.json() as { data: { product: { brand: string | null } } }).data.product.brand, 'Monoprix Select');

  const unbrandedCreate = await fetch(`${baseUrl}/admin/products`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      sku: 'RICE-002',
      name: 'Plain Rice',
      description: 'Another test pantry product.',
      categoryId: category.id,
      price: '8.50',
      stock: 3,
      imageUrl: 'https://images.example.test/plain-rice.jpg',
      altText: 'Bag of plain rice',
      imageSource: 'approved-upload',
      license: 'Approved internal demonstration image',
    }),
  });
  assert.equal(unbrandedCreate.status, 201);
  assert.equal(createdProducts[1].brand, undefined);
  assert.equal((await unbrandedCreate.json() as { data: { product: { brand?: string | null } } }).data.product.brand, null);

  const edited = await fetch(`${baseUrl}/admin/products/${product.id}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ price: '15.00', stock: 7, brand: 'Fresh Choice' }),
  });
  assert.equal(edited.status, 200);
  assert.equal((mirrorData?.price as { toString(): string }).toString(), '15');
  assert.equal(mirrorData?.stock, 7);
  assert.equal(updatedData?.brand, 'Fresh Choice');
  assert.equal((await edited.json() as { data: { product: { brand: string | null } } }).data.product.brand, 'Fresh Choice');
  const clearBrand = await fetch(`${baseUrl}/admin/products/${product.id}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ brand: null }),
  });
  assert.equal(clearBrand.status, 200);
  assert.equal(updatedData?.brand, null);
  const stockMovement = inventoryMovements.find((entry) => (
    (entry.data as { type?: string }).type === 'ADMIN_ADJUSTMENT'
  ));
  assert.equal((stockMovement?.data as { quantity: number }).quantity, 2);
  const stockAudit = auditEntries.find((entry) => (
    (entry.data as { action?: string }).action === 'PRODUCT_UPDATED'
  ));
  assert.match(String((stockAudit?.data as { details: string }).details), /stock 5 -> 7/);

  const staffRestore = await fetch(`${baseUrl}/admin/products/${product.id}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ isActive: true }),
  });
  assert.equal(staffRestore.status, 403);

  const archivedResponse = await fetch(`${baseUrl}/admin/products/${product.id}`, {
    method: 'DELETE',
    headers: { Cookie: headers.Cookie },
  });
  assert.equal(archivedResponse.status, 403);
  stub(prisma.user, 'findUnique', async () => adminUser);
  const adminArchive = await fetch(`${baseUrl}/admin/products/${product.id}`, {
    method: 'DELETE',
    headers: { Cookie: cookieFor('ADMIN') },
  });
  assert.equal(adminArchive.status, 200);
  assert.equal(archived, true);
});

test('staff can create products with generated SKUs and one or more package sizes', async () => {
  const staffUser = { ...testUser, role: 'STAFF', isActive: true };
  const category = { id: 'category-simple-create', name: 'Pantry', slug: 'pantry' };
  const createdProducts: Array<Record<string, unknown>> = [];
  const inventoryMovements: Array<Record<string, unknown>> = [];
  stub(prisma.user, 'findUnique', async () => staffUser);
  stub(prisma.category, 'findUnique', async () => category);
  stub(prisma.product, 'create', async (argument) => {
    const data = (argument as { data: Record<string, unknown> }).data;
    createdProducts.push(data);
    const variants = (data.variants as { create: Array<Record<string, unknown>> }).create;
    return { ...data, id: `simple-product-${createdProducts.length}`, variants: variants.map((variant, index) => ({ id: `simple-variant-${index}`, ...variant })) };
  });
  stub(prisma.inventoryMovement, 'create', async (argument) => {
    inventoryMovements.push(argument as Record<string, unknown>);
    return {};
  });
  stub(prisma.auditLog, 'create', async () => ({}));
  stub(prisma, '$transaction', async (callback) => (
    (callback as (transaction: typeof prisma) => Promise<unknown>)(prisma)
  ));

  const headers = { 'Content-Type': 'application/json', Cookie: cookieFor('STAFF') };
  const createProduct = (name: string, packages: Array<{ packageSize: string; price: string; stock: number }>) => fetch(`${baseUrl}/admin/products`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      name,
      categoryId: category.id,
      imageUrl: 'https://images.example.test/simple-product.jpg',
      packages,
    }),
  });

  const singlePackage = await createProduct('Single Rice', [{ packageSize: '400 g', price: '8.50', stock: 3 }]);
  assert.equal(singlePackage.status, 201);
  const singleData = createdProducts[0];
  const singleVariants = (singleData.variants as { create: Array<Record<string, unknown>> }).create;
  assert.match(String(singleData.sku), /^MPX-[A-F0-9]{20}$/);
  assert.equal(singleVariants.length, 1);
  assert.equal(singleVariants[0].name, '400g');
  assert.equal((singleVariants[0].quantity as { toString(): string }).toString(), '400');
  assert.equal(singleVariants[0].unit, 'g');
  assert.equal(singleVariants[0].sku, singleData.sku);
  assert.equal(singleVariants[0].isDefault, true);
  assert.equal(singleData.description, '');
  assert.equal(singleData.altText, 'Single Rice product image');
  assert.equal(singleData.imageStatus, 'NEEDS_REVIEW');

  const multiPackage = await createProduct('Packaged Beans', [
    { packageSize: '1 litre', price: '10', stock: 0 },
    { packageSize: '6 pieces', price: '25.99', stock: 7 },
  ]);
  assert.equal(multiPackage.status, 201);
  const multiData = createdProducts[1];
  const multiVariants = (multiData.variants as { create: Array<Record<string, unknown>> }).create;
  assert.equal(multiVariants.length, 2);
  assert.equal(multiVariants[0].name, '1 litre');
  assert.equal(multiVariants[0].unit, 'litre');
  assert.equal(multiVariants[0].isDefault, true);
  assert.equal(multiVariants[1].name, '6 pieces');
  assert.equal(multiVariants[1].unit, 'pieces');
  assert.equal(multiVariants[1].isDefault, false);
  assert.notEqual(multiVariants[0].sku, multiVariants[1].sku);
  assert.notEqual(singleData.sku, multiData.sku);
  assert.equal(inventoryMovements.length, 2);
  assert.equal((inventoryMovements[1].data as { quantity: number }).quantity, 7);
});

test('simplified product creation rejects duplicate package sizes and invalid price or stock', async () => {
  const staffUser = { ...testUser, role: 'STAFF', isActive: true };
  const category = { id: 'category-simple-validation', name: 'Pantry', slug: 'pantry' };
  let createCount = 0;
  stub(prisma.user, 'findUnique', async () => staffUser);
  stub(prisma.category, 'findUnique', async () => category);
  stub(prisma.product, 'create', async () => { createCount += 1; return {}; });
  stub(prisma, '$transaction', async (callback) => (
    (callback as (transaction: typeof prisma) => Promise<unknown>)(prisma)
  ));

  const headers = { 'Content-Type': 'application/json', Cookie: cookieFor('STAFF') };
  const post = (packages: Array<{ packageSize: string; price: string; stock: unknown }>) => fetch(`${baseUrl}/admin/products`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      name: 'Validation Product',
      categoryId: category.id,
      imageUrl: 'https://images.example.test/validation-product.jpg',
      packages,
    }),
  });
  const duplicate = await post([
    { packageSize: '400 g', price: '8.50', stock: 3 },
    { packageSize: '400g', price: '9.00', stock: 2 },
  ]);
  assert.equal(duplicate.status, 400);
  const equivalentSize = await post([
    { packageSize: '1 kg', price: '8.50', stock: 3 },
    { packageSize: '1.0 kg', price: '9.00', stock: 2 },
  ]);
  assert.equal(equivalentSize.status, 400);
  const invalid = await post([{ packageSize: '400 g', price: '0', stock: 100001 }]);
  assert.equal(invalid.status, 400);
  const zeroSize = await post([{ packageSize: '0 g', price: '8.50', stock: 3 }]);
  assert.equal(zeroSize.status, 400);
  assert.equal(createCount, 0);
});

test('staff cannot manage categories, user roles, audit logs, or cancel orders', async () => {
  const staffUser = { ...testUser, role: 'STAFF', isActive: true };
  stub(prisma.user, 'findUnique', async () => staffUser);

  const category = await fetch(`${baseUrl}/admin/categories`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookieFor('STAFF') },
    body: JSON.stringify({ name: 'Restricted category' }),
  });
  assert.equal(category.status, 403);

  const roleChange = await fetch(`${baseUrl}/admin/users/user-test-2`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: cookieFor('STAFF') },
    body: JSON.stringify({ role: 'ADMIN' }),
  });
  assert.equal(roleChange.status, 403);

  const auditLogs = await fetch(`${baseUrl}/admin/audit-logs`, {
    headers: { Cookie: cookieFor('STAFF') },
  });
  assert.equal(auditLogs.status, 403);

  const cancellation = await fetch(`${baseUrl}/admin/orders/order-test-1/status`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: cookieFor('STAFF') },
    body: JSON.stringify({ status: 'CANCELLED' }),
  });
  assert.equal(cancellation.status, 403);
});

test('staff order listings exclude payment credential and payload relations', async () => {
  const staffUser = { ...testUser, role: 'STAFF', isActive: true };
  let orderQuery: { include?: Record<string, unknown> } | undefined;
  stub(prisma.user, 'findUnique', async () => staffUser);
  stub(prisma.order, 'findMany', async (argument) => {
    orderQuery = argument as { include?: Record<string, unknown> };
    return [{
      id: 'order-test-1',
      customerName: 'Test Customer',
      paymentStatus: 'PENDING',
      paymentMethod: 'CASH_ON_DELIVERY',
    }];
  });

  const response = await fetch(`${baseUrl}/admin/orders`, {
    headers: { Cookie: cookieFor('STAFF') },
  });
  assert.equal(response.status, 200);
  assert.equal(orderQuery?.include?.payment, undefined);
  assert.equal('payment' in (await response.json() as { data: { orders: Array<Record<string, unknown>> } }).data.orders[0], false);
});

test('staff cannot manage user accounts or authorize refunds', async () => {
  const staffUser = { ...testUser, role: 'STAFF', isActive: true };
  stub(prisma.user, 'findUnique', async () => staffUser);

  const users = await fetch(`${baseUrl}/admin/users`, {
    headers: { Cookie: cookieFor('STAFF') },
  });
  assert.equal(users.status, 403);

  const refund = await fetch(`${baseUrl}/admin/orders/order-test-1/refund-authorizations`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookieFor('STAFF') },
    body: JSON.stringify({ reason: 'Customer request' }),
  });
  assert.equal(refund.status, 403);
});

test('Monime initiates an idempotent SLE hosted checkout using minor units', async () => {
  const payment = {
    id: 'payment-monime-1',
    orderId: 'order-monime-1',
    provider: 'monime',
    transactionRef: 'MONIME-test-ref',
    amount: { toString: () => '20251.00' },
    currency: 'SLE',
    status: 'PENDING',
    providerSessionId: null,
    payload: null,
  };
  const order = { id: payment.orderId, userId: testUser.id, status: 'PENDING', payment };
  let requestUrl = '';
  let requestInit: RequestInit | undefined;
  let savedData: Record<string, unknown> | undefined;
  stub(prisma.user, 'findUnique', async () => ({ ...testUser, isActive: true }));
  stub(prisma.order, 'findFirst', async () => order);
  stub(globalThis, 'fetch', async (input, init) => {
    requestUrl = String(input);
    requestInit = init;
    if (requestUrl.startsWith('https://api.monime.io/')) {
      return new Response(JSON.stringify({
        success: true,
        result: { id: 'chk-test-1', status: 'pending', redirectUrl: 'https://checkout.monime.io/test-session' },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return httpFetch(input, init);
  });
  stub(prisma.payment, 'updateMany', async (argument) => {
    savedData = (argument as { data: Record<string, unknown> }).data;
    return { count: 1 };
  });
  stub(prisma.paymentEvent, 'create', async () => ({}));
  stub(prisma, '$transaction', async (callback) => (
    (callback as (transaction: typeof prisma) => Promise<unknown>)(prisma)
  ));

  const response = await fetch(`${baseUrl}/payments/initiate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookieFor() },
    body: JSON.stringify({ orderId: order.id }),
  });
  assert.equal(response.status, 200);
  assert.equal(requestUrl, 'https://api.monime.io/v1/checkout-sessions');
  assert.match(String(requestInit?.headers && new Headers(requestInit.headers).get('Idempotency-Key')), /^monoprix-payment-monime-1-/);
  const body = JSON.parse(String(requestInit?.body)) as {
    reference: string;
    lineItems: Array<{ price: { currency: string; value: number } }>;
  };
  assert.equal(body.reference, payment.transactionRef);
  assert.deepEqual(body.lineItems[0].price, { currency: 'SLE', value: 2025100 });
  assert.equal('paymentOptions' in body, false);
  assert.equal(savedData?.providerSessionId, 'chk-test-1');
  assert.equal((await response.json() as { data: { payment: { redirectUrl: string } } }).data.payment.redirectUrl, 'https://checkout.monime.io/test-session');
});

test('Monime success callback accepts the provider POST and redirects to order status', async () => {
  const response = await fetch(`${baseUrl}/payments/monime/success?orderId=order-test-1`, {
    method: 'POST',
    redirect: 'manual',
  });
  assert.equal(response.status, 303);
  assert.equal(response.headers.get('location'), 'http://localhost:5173/orders?payment=returned&orderId=order-test-1');
});

function monimeWebhookBody(eventName: string, sessionStatus: string, eventId = `wke-${eventName}`) {
  return JSON.stringify({
    apiVersion: 'caph.2025-08-23',
    event: { id: eventId, name: eventName, timestamp: String(Math.floor(Date.now() / 1000)) },
    object: { id: 'chk-test-1', type: 'checkout_session' },
    data: { id: 'chk-test-1', status: sessionStatus },
  });
}

function stubMonimeSession(status: string, options: { reference?: string; currency?: string; amount?: number } = {}) {
  stub(globalThis, 'fetch', async (input, init) => {
    if (!String(input).startsWith('https://api.monime.io/')) return httpFetch(input, init);
    return new Response(JSON.stringify({
      success: true,
      result: {
        id: 'chk-test-1',
        status,
        reference: options.reference ?? 'MONIME-test-ref',
        ...(status === 'completed' ? {
          lineItems: { data: [{
            quantity: 1,
            price: { currency: options.currency ?? 'SLE', value: options.amount ?? 2025100 },
          }] },
        } : {}),
      },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
}

function stubMonimeWebhookPayment() {
  stub(prisma.payment, 'findFirst', async () => ({
    id: 'payment-monime-1',
    orderId: 'order-monime-1',
    provider: 'monime',
    providerSessionId: 'chk-test-1',
    transactionRef: 'MONIME-test-ref',
    amount: { toString: () => '20251.00' },
    currency: 'SLE',
    status: 'PENDING',
    order: {
      id: 'order-monime-1',
      userId: testUser.id,
      status: 'PENDING',
      total: { toString: () => '20251.00' },
    },
  }));
}

async function assertMonimeSessionMismatchRejected(
  options: { reference?: string; currency?: string; amount?: number },
  eventId: string,
) {
  let paymentUpdated = false;
  stubMonimeWebhookPayment();
  stubMonimeSession('completed', options);
  stub(prisma.payment, 'updateMany', async () => { paymentUpdated = true; return { count: 1 }; });
  const rawBody = monimeWebhookBody('checkout_session.completed', 'completed', eventId);
  const response = await fetch(`${baseUrl}/payments/webhooks/monime`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'monime-signature': monimeSignature(rawBody) },
    body: rawBody,
  });
  assert.equal(response.status, 409);
  assert.equal(paymentUpdated, false);
}

test('Monime completed webhook verifies current session and records payment as paid', async () => {
  let paymentStatus = '';
  let orderStatus: unknown;
  let lifecycleStatus: unknown;
  stubMonimeWebhookPayment();
  stubMonimeSession('completed');
  stub(prisma.paymentEvent, 'create', async () => ({}));
  stub(prisma.payment, 'updateMany', async (argument) => {
    paymentStatus = (argument as { data: { status: string } }).data.status;
    return { count: 1 };
  });
  stub(prisma.order, 'update', async (argument) => {
    orderStatus = (argument as { data: { paymentStatus: string } }).data.paymentStatus;
    lifecycleStatus = (argument as { data: { status?: string } }).data.status;
    return {};
  });
  stub(prisma.notification, 'create', async () => ({}));
  stub(prisma, '$transaction', async (callback) => (
    (callback as (transaction: typeof prisma) => Promise<unknown>)(prisma)
  ));
  const rawBody = monimeWebhookBody('checkout_session.completed', 'completed');
  const response = await fetch(`${baseUrl}/payments/webhooks/monime`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'monime-signature': monimeSignature(rawBody) },
    body: rawBody,
  });
  assert.equal(response.status, 200);
  assert.equal(paymentStatus, 'PAID');
  assert.equal(orderStatus, 'PAID');
  assert.equal(lifecycleStatus, 'CONFIRMED');
});

test('Monime completed webhook rejects amount mismatches without updating payment', async () => {
  await assertMonimeSessionMismatchRejected({ amount: 2025099 }, 'wke-wrong-amount');
});

test('Monime completed webhook rejects currency mismatches without updating payment', async () => {
  await assertMonimeSessionMismatchRejected({ currency: 'USD' }, 'wke-wrong-currency');
});

test('Monime completed webhook rejects reference mismatches without updating payment', async () => {
  await assertMonimeSessionMismatchRejected({ reference: 'MONIME-wrong-ref' }, 'wke-wrong-reference');
});

test('Monime completed webhook for a cancelled order records the payment and flags it for refund', async () => {
  let paymentStatus = '';
  let orderUpdateData: Record<string, unknown> | undefined;
  let confirmed = false;
  stub(prisma.payment, 'findFirst', async () => ({
    id: 'payment-monime-1',
    orderId: 'order-monime-1',
    provider: 'monime',
    providerSessionId: 'chk-test-1',
    transactionRef: 'MONIME-test-ref',
    amount: { toString: () => '20251.00' },
    currency: 'SLE',
    status: 'FAILED',
    order: {
      id: 'order-monime-1',
      userId: testUser.id,
      status: 'CANCELLED',
      total: { toString: () => '20251.00' },
    },
  }));
  stubMonimeSession('completed');
  stub(prisma.paymentEvent, 'create', async () => ({}));
  stub(prisma.payment, 'updateMany', async (argument) => {
    paymentStatus = (argument as { data: { status: string } }).data.status;
    return { count: 1 };
  });
  stub(prisma.order, 'updateMany', async (argument) => {
    orderUpdateData = (argument as { data: Record<string, unknown> }).data;
    return { count: 1 };
  });
  stub(prisma.order, 'update', async () => { confirmed = true; return {}; });
  stub(prisma.auditLog, 'create', async () => ({}));
  stub(prisma.notification, 'create', async () => ({}));
  stub(prisma, '$transaction', async (callback) => (
    (callback as (transaction: typeof prisma) => Promise<unknown>)(prisma)
  ));
  const rawBody = monimeWebhookBody('checkout_session.completed', 'completed', 'wke-paid-after-cancel');
  const response = await fetch(`${baseUrl}/payments/webhooks/monime`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'monime-signature': monimeSignature(rawBody) },
    body: rawBody,
  });
  // Returning 200 acknowledges the event so the provider stops retrying it.
  assert.equal(response.status, 200);
  assert.equal((await response.json() as { data: { refundRequired: boolean } }).data.refundRequired, true);
  assert.equal(paymentStatus, 'PAID');
  assert.deepEqual(orderUpdateData, { paymentStatus: 'REFUND_REQUIRED' });
  assert.equal(confirmed, false);
});

test('Monime cancelled checkout marks payment failed and leaves order unconfirmed', async () => {
  let paymentStatus = '';
  let orderPaymentStatus: unknown;
  stubMonimeWebhookPayment();
  stubMonimeSession('cancelled');
  stub(prisma.paymentEvent, 'create', async () => ({}));
  stub(prisma.payment, 'updateMany', async (argument) => {
    paymentStatus = (argument as { data: { status: string } }).data.status;
    return { count: 1 };
  });
  stub(prisma.order, 'updateMany', async (argument) => {
    orderPaymentStatus = (argument as { data: { paymentStatus: string } }).data.paymentStatus;
    return { count: 1 };
  });
  stub(prisma.notification, 'create', async () => ({}));
  stub(prisma, '$transaction', async (callback) => (
    (callback as (transaction: typeof prisma) => Promise<unknown>)(prisma)
  ));
  const rawBody = monimeWebhookBody('checkout_session.cancelled', 'cancelled');
  const response = await fetch(`${baseUrl}/payments/webhooks/monime`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'monime-signature': monimeSignature(rawBody) },
    body: rawBody,
  });
  assert.equal(response.status, 200);
  assert.equal(paymentStatus, 'FAILED');
  assert.equal(orderPaymentStatus, 'FAILED');
});

test('Monime duplicate webhook event is acknowledged without repeating payment effects', async () => {
  stubMonimeWebhookPayment();
  stubMonimeSession('completed');
  stub(prisma.paymentEvent, 'create', async () => {
    throw Object.assign(new Error('Duplicate event'), { code: 'P2002' });
  });
  stub(prisma, '$transaction', async (callback) => (
    (callback as (transaction: typeof prisma) => Promise<unknown>)(prisma)
  ));
  const rawBody = monimeWebhookBody('checkout_session.completed', 'completed', 'wke-duplicate');
  const response = await fetch(`${baseUrl}/payments/webhooks/monime`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'monime-signature': monimeSignature(rawBody) },
    body: rawBody,
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json() as { data: { duplicate: boolean } }).data.duplicate, true);
});

test('Monime webhook rejects invalid signatures before loading or changing payment state', async () => {
  let paymentLookups = 0;
  stub(prisma.payment, 'findFirst', async () => { paymentLookups += 1; return null; });
  const rawBody = monimeWebhookBody('checkout_session.completed', 'completed');
  const response = await fetch(`${baseUrl}/payments/webhooks/monime`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'monime-signature': 't=1,v1=invalid' },
    body: rawBody,
  });
  assert.equal(response.status, 401);
  assert.equal(paymentLookups, 0);
});

test('Monime webhook accepts requests from external origins and proxies without CSRF rejection', async () => {
  const rawBody = ` {\n  "apiVersion": "caph.2025-08-23",\n  "event": { "id": "wke-external-origin", "name": "external.probe", "timestamp": "2026-11-14T10:00:00Z" },\n  "object": { "id": "chk-external-origin", "type": "checkout_session" },\n  "data": { "id": "chk-external-origin" }\n} `;
  const response = await fetch(`${baseUrl}/payments/webhooks/monime`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Origin': 'https://petroleum-blizzard-implosive.ngrok-free.dev',
      'monime-signature': monimeSignature(rawBody),
    },
    body: rawBody,
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { data: { accepted: true, ignored: true } });
});

test('Monime compatibility webhook accepts a correctly signed raw body at the registered path', async () => {
  const rawBody = ` {\n  "apiVersion": "caph.2025-08-23",\n  "event": { "id": "wke-compatibility", "name": "compatibility.probe", "timestamp": "2026-11-14T10:00:00Z" },\n  "object": { "id": "chk-compatibility", "type": "checkout_session" },\n  "data": { "id": "chk-compatibility" }\n} `;
  const response = await fetch(`${originUrl}/webhooks/monime`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'monime-signature': monimeSignature(rawBody) },
    body: rawBody,
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { data: { accepted: true, ignored: true } });
});

test('Monime compatibility webhook rejects invalid signatures at the registered path', async () => {
  let paymentLookups = 0;
  stub(prisma.payment, 'findFirst', async () => { paymentLookups += 1; return null; });
  const rawBody = monimeWebhookBody('checkout_session.completed', 'completed');
  const response = await fetch(`${originUrl}/webhooks/monime`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'monime-signature': 't=1,v1=invalid' },
    body: rawBody,
  });
  assert.equal(response.status, 401);
  assert.equal(paymentLookups, 0);
});

test('checkout prices orders from the database, reserves stock, and empties the cart transactionally', async () => {
  const product = {
    id: 'product-test-1',
    name: 'Test Rice',
    price: '125.50',
    stock: 5,
    isActive: true,
  };
  const variant = {
    id: 'variant-test-1',
    productId: product.id,
    name: 'Standard',
    quantity: '1',
    unit: 'item',
    sku: 'RICE-001',
    price: '125.50',
    stock: 5,
    isActive: true,
    isDefault: true,
  };
  let orderCreate: Record<string, unknown> | undefined;
  let stockUpdate: Record<string, unknown> | undefined;
  let cartCleared = false;
  stub(prisma.order, 'findFirst', async () => null);
  stub(prisma.cart, 'findUnique', async () => ({
    id: 'cart-test-1',
    items: [{ productId: product.id, variantId: variant.id, quantity: 2, product, variant }],
  }));
  stub(prisma.productVariant, 'updateMany', async (argument) => {
    stockUpdate = argument as Record<string, unknown>;
    return { count: 1 };
  });
  let mirrorUpdate: Record<string, unknown> | undefined;
  stub(prisma.productVariant, 'findFirst', async () => ({ stock: 3, price: variant.price, sku: variant.sku }));
  stub(prisma.product, 'update', async (argument) => {
    mirrorUpdate = argument as Record<string, unknown>;
    return { ...product };
  });
  stub(prisma.inventoryMovement, 'create', async () => ({}));
  stub(prisma.order, 'create', async (argument) => {
    orderCreate = argument as Record<string, unknown>;
    return { id: 'order-test-1', total: '20251.00', email: null };
  });
  stub(prisma.paymentEvent, 'create', async () => ({}));
  stub(prisma.cartItem, 'deleteMany', async () => { cartCleared = true; return { count: 1 }; });
  stub(prisma.auditLog, 'create', async () => ({}));
  stub(prisma.notification, 'create', async () => ({}));
  stub(prisma, '$transaction', async (callback) => {
    assert.equal(typeof callback, 'function');
    return (callback as (transaction: typeof prisma) => Promise<unknown>)(prisma);
  });

  const order = await createOrder(testUser.id, {
    customerName: testUser.name,
    phone: '+232000000',
    addressLine: '1 Test Street',
    area: 'Freetown',
    paymentMethod: 'CASH_ON_DELIVERY',
    idempotencyKey: 'a89f9ca5-59f9-41b8-ae24-01c099a3a840',
  });

  assert.equal(order.id, 'order-test-1');
  assert.equal(((orderCreate?.data as { subtotal: { toString(): string } }).subtotal).toString(), '251');
  assert.equal(((orderCreate?.data as { total: { toString(): string } }).total).toString(), '301');
  assert.equal((stockUpdate?.where as { stock: { gte: number } }).stock.gte, 2);
  assert.equal((stockUpdate?.data as { stock: { decrement: number } }).stock.decrement, 2);
  assert.deepEqual(mirrorUpdate?.data, { stock: 3, price: variant.price, sku: variant.sku });
  assert.equal(cartCleared, true);
});

test('order cancellation follows valid transitions and records stock restoration', async () => {
  let stockRestored: Record<string, unknown> | undefined;
  let movement: Record<string, unknown> | undefined;
  let orderUpdate: Record<string, unknown> | undefined;
  let newStatus = '';
  stub(prisma.order, 'findUnique', async () => ({
    id: 'order-test-1',
    status: 'PENDING',
    paymentStatus: 'PENDING',
    paymentMethod: 'CASH_ON_DELIVERY',
    items: [{ productId: 'product-test-1', quantity: 2 }],
  }));
  stub(prisma.product, 'update', async (argument) => {
    stockRestored = argument as Record<string, unknown>;
    return {};
  });
  stub(prisma.inventoryMovement, 'create', async (argument) => {
    movement = argument as Record<string, unknown>;
    return {};
  });
  let claimWhere: Record<string, unknown> | undefined;
  stub(prisma.order, 'updateMany', async (argument) => {
    claimWhere = (argument as { where: Record<string, unknown> }).where;
    return { count: 1 };
  });
  stub(prisma.order, 'update', async (argument) => {
    orderUpdate = argument as Record<string, unknown>;
    const data = (argument as { data: { status: string } }).data;
    newStatus = data.status;
    return {
      id: 'order-test-1',
      status: data.status,
      userId: testUser.id,
      email: null,
    };
  });
  stub(prisma.notification, 'create', async () => ({}));
  stub(prisma.auditLog, 'create', async () => ({}));
  stub(prisma, '$transaction', async (callback) => {
    assert.equal(typeof callback, 'function');
    return (callback as (transaction: typeof prisma) => Promise<unknown>)(prisma);
  });

  const order = await updateOrderStatus('order-test-1', 'CANCELLED', 'staff-test-1');
  assert.equal(order.status, 'CANCELLED');
  assert.equal(newStatus, 'CANCELLED');
  assert.deepEqual(claimWhere, { id: 'order-test-1', status: 'PENDING' });
  assert.equal(orderUpdate?.include, undefined);
  assert.equal('user' in order, false);
  assert.equal((stockRestored?.data as { stock: { increment: number } }).stock.increment, 2);
  assert.equal((movement?.data as { type: string }).type, 'ORDER_CANCELLATION');
});

test('a cancellation that loses the status race restores no stock and writes nothing', async () => {
  let stockRestored = false;
  let movementCreated = false;
  let auditCreated = false;
  stub(prisma.order, 'findUnique', async () => ({
    id: 'order-test-1',
    status: 'PENDING',
    paymentStatus: 'PENDING',
    paymentMethod: 'CASH_ON_DELIVERY',
    items: [{ productId: 'product-test-1', variantId: 'variant-test-1', quantity: 2 }],
  }));
  // Another transaction cancelled the order first, so the conditional claim matches no rows.
  stub(prisma.order, 'updateMany', async () => ({ count: 0 }));
  stub(prisma.productVariant, 'update', async () => { stockRestored = true; return {}; });
  stub(prisma.product, 'update', async () => { stockRestored = true; return {}; });
  stub(prisma.inventoryMovement, 'create', async () => { movementCreated = true; return {}; });
  stub(prisma.auditLog, 'create', async () => { auditCreated = true; return {}; });
  stub(prisma, '$transaction', async (callback) => (
    (callback as (transaction: typeof prisma) => Promise<unknown>)(prisma)
  ));
  await assert.rejects(
    updateOrderStatus('order-test-1', 'CANCELLED', 'staff-test-1'),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'ORDER_STATUS_CONFLICT',
  );
  assert.equal(stockRestored, false);
  assert.equal(movementCreated, false);
  assert.equal(auditCreated, false);
});

test('unpaid Monime orders cannot be confirmed', async () => {
  stub(prisma.order, 'findUnique', async () => ({
    id: 'order-test-1',
    status: 'PENDING',
    paymentStatus: 'PENDING',
    paymentMethod: 'MONIME',
    items: [],
  }));
  stub(prisma, '$transaction', async (callback) => (
    (callback as (transaction: typeof prisma) => Promise<unknown>)(prisma)
  ));
  await assert.rejects(
    updateOrderStatus('order-test-1', 'CONFIRMED', 'staff-test-1'),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'PAYMENT_REQUIRED',
  );
});

test('failed Monime orders can be cancelled and audited without refund authorization', async () => {
  let updatedStatus = '';
  stub(prisma.order, 'findUnique', async () => ({
    id: 'order-test-1',
    status: 'PENDING',
    paymentStatus: 'FAILED',
    paymentMethod: 'MONIME',
    items: [],
  }));
  stub(prisma.order, 'updateMany', async () => ({ count: 1 }));
  stub(prisma.order, 'update', async (argument) => {
    updatedStatus = (argument as { data: { status: string } }).data.status;
    return { id: 'order-test-1', status: updatedStatus, userId: testUser.id, email: null };
  });
  stub(prisma.notification, 'create', async () => ({}));
  stub(prisma.auditLog, 'create', async () => ({}));
  stub(prisma, '$transaction', async (callback) => (
    (callback as (transaction: typeof prisma) => Promise<unknown>)(prisma)
  ));
  const order = await updateOrderStatus('order-test-1', 'CANCELLED', 'staff-test-1');
  assert.equal(order.status, 'CANCELLED');
  assert.equal(updatedStatus, 'CANCELLED');
});

test('administrators can authorize a refund for an order flagged after a cancelled-order payment', async () => {
  let authorizedEvent: Record<string, unknown> | undefined;
  stub(prisma.user, 'findUnique', async () => ({ ...testUser, role: 'ADMIN', isActive: true }));
  stub(prisma.order, 'findUnique', async () => ({
    id: 'order-test-1',
    paymentStatus: 'REFUND_REQUIRED',
    payment: { id: 'payment-test-1', provider: 'monime', status: 'PAID' },
  }));
  stub(prisma.paymentEvent, 'create', async (argument) => {
    authorizedEvent = argument as Record<string, unknown>;
    return {};
  });
  stub(prisma.auditLog, 'create', async () => ({}));
  stub(prisma, '$transaction', async (callback) => (
    (callback as (transaction: typeof prisma) => Promise<unknown>)(prisma)
  ));
  const response = await fetch(`${baseUrl}/admin/orders/order-test-1/refund-authorizations`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookieFor('ADMIN') },
    body: JSON.stringify({ reason: 'Paid after the order was cancelled' }),
  });
  assert.equal(response.status, 201);
  assert.equal((authorizedEvent?.data as { eventType: string }).eventType, 'REFUND_AUTHORIZED');
  assert.equal((await response.json() as { data: { processed: boolean } }).data.processed, false);
});

// Standard checkout stubs shared by the tests below.
function stubCheckoutWrites(options: { emailSend?: unknown } = {}) {
  const product = { id: 'product-test-1', name: 'Test Rice', price: '125.50', stock: 5, isActive: true };
  const variant = {
    id: 'variant-test-1', productId: product.id, name: 'Standard', quantity: '1', unit: 'item',
    sku: 'RICE-001', price: '125.50', stock: 5, isActive: true, isDefault: true,
  };
  stub(prisma.order, 'findFirst', async () => null);
  stub(prisma.cart, 'findUnique', async () => ({
    id: 'cart-test-1',
    items: [{ productId: product.id, variantId: variant.id, quantity: 2, product, variant }],
  }));
  stub(prisma.productVariant, 'updateMany', async () => ({ count: 1 }));
  stub(prisma.productVariant, 'findFirst', async () => ({ stock: 3, price: variant.price, sku: variant.sku }));
  stub(prisma.product, 'update', async () => ({ ...product }));
  stub(prisma.inventoryMovement, 'create', async () => ({}));
  stub(prisma.order, 'create', async () => ({ id: 'order-test-1', total: '301.00', email: 'buyer@example.test', userId: testUser.id }));
  stub(prisma.paymentEvent, 'create', async () => ({}));
  stub(prisma.cartItem, 'deleteMany', async () => ({ count: 1 }));
  stub(prisma.auditLog, 'create', async () => ({}));
  stub(prisma.notification, 'create', async () => ({}));
  stub(prisma, '$transaction', async (callback) => (
    (callback as (transaction: typeof prisma) => Promise<unknown>)(prisma)
  ));
  if (options.emailSend) stub(emailProvider, 'send', options.emailSend);
}

const checkoutInput = {
  customerName: testUser.name,
  phone: '+232000000',
  addressLine: '1 Test Street',
  area: 'Freetown',
  paymentMethod: 'CASH_ON_DELIVERY' as const,
};

test('order confirmation email is sent in the background and cannot delay checkout', { timeout: 5_000 }, async () => {
  stubCheckoutWrites({ emailSend: () => new Promise<void>(() => {}) }); // provider never answers
  const order = await createOrder(testUser.id, {
    ...checkoutInput,
    email: 'buyer@example.test',
    idempotencyKey: '3c1e8c9a-2f3d-4b8e-9a7c-5d6e7f8a9b0c',
  });
  assert.equal(order.id, 'order-test-1');
});

test('a duplicate checkout submit replays the original order and sends no second email', async () => {
  const original = { id: 'order-test-1', items: [], payment: null, delivery: null, total: '301.00' };
  let lookups = 0;
  let emailsSent = 0;
  stubCheckoutWrites({ emailSend: async () => { emailsSent += 1; } });
  // The first lookup finds nothing; the replay after the unique-constraint failure finds the original.
  stub(prisma.order, 'findFirst', async () => { lookups += 1; return lookups === 1 ? null : original; });
  stub(prisma, '$transaction', async () => {
    throw Object.assign(new Error('Unique constraint failed on (userId, idempotencyKey)'), { code: 'P2002' });
  });
  const order = await createOrder(testUser.id, {
    ...checkoutInput,
    email: 'buyer@example.test',
    idempotencyKey: '7a2b3c4d-5e6f-4a8b-9c0d-1e2f3a4b5c6d',
  });
  assert.equal(order, original);
  assert.equal(emailsSent, 0);
});

test('a non-idempotency unique violation is not mistaken for a replay', async () => {
  stubCheckoutWrites();
  stub(prisma, '$transaction', async () => {
    throw Object.assign(new Error('Unique constraint failed on sku'), { code: 'P2002' });
  });
  await assert.rejects(
    createOrder(testUser.id, { ...checkoutInput, idempotencyKey: '8b3c4d5e-6f7a-4b9c-8d0e-2f3a4b5c6d7e' }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'P2002',
  );
});

test('Resend requests carry a timeout signal so a hung provider cannot hold a request open', async () => {
  const { config } = await import('../src/lib/config.js');
  const previous = { key: config.RESEND_API_KEY, from: config.RESEND_FROM_EMAIL };
  config.RESEND_API_KEY = 're_test_key_for_unit_tests';
  config.RESEND_FROM_EMAIL = 'orders@example.test';
  let signal: AbortSignal | undefined;
  try {
    stub(globalThis, 'fetch', async (_input, init) => {
      signal = init?.signal ?? undefined;
      return new Response('{}', { status: 200 });
    });
    await emailProvider.send({ to: 'buyer@example.test', subject: 'Test', text: 'Test' });
  } finally {
    config.RESEND_API_KEY = previous.key;
    config.RESEND_FROM_EMAIL = previous.from;
  }
  assert.ok(signal instanceof AbortSignal);
});

test('a concurrent payment initiation reuses the checkout session that was stored first', async () => {
  const payment = {
    id: 'payment-monime-1',
    orderId: 'order-test-1',
    provider: 'monime',
    transactionRef: 'MONIME-test-ref',
    amount: { toString: () => '20251.00' },
    currency: 'SLE',
    status: 'PENDING',
    providerSessionId: null,
    payload: null,
  };
  const eventTypes: string[] = [];
  const monimeCalls: Array<{ method: string; url: string }> = [];
  stub(prisma.user, 'findUnique', async () => ({ ...testUser, isActive: true }));
  stub(prisma.order, 'findFirst', async () => ({ id: payment.orderId, userId: testUser.id, status: 'PENDING', payment }));
  stub(globalThis, 'fetch', async (input, init) => {
    if (String(input).startsWith('https://api.monime.io/')) {
      monimeCalls.push({ method: init?.method ?? 'GET', url: String(input) });
      if (init?.method === 'DELETE') {
        return new Response(JSON.stringify({ success: true, messages: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        success: true,
        result: { id: 'chk-losing-session', status: 'pending', redirectUrl: 'https://checkout.monime.io/losing-session' },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return httpFetch(input, init);
  });
  // This request lost the race: the other request already stored its session.
  stub(prisma.payment, 'updateMany', async () => ({ count: 0 }));
  stub(prisma.payment, 'findUniqueOrThrow', async () => ({
    ...payment,
    providerSessionId: 'chk-winning-session',
    payload: JSON.stringify({ redirectUrl: 'https://checkout.monime.io/winning-session' }),
  }));
  stub(prisma.paymentEvent, 'create', async (argument) => {
    eventTypes.push((argument as { data: { eventType: string } }).data.eventType);
    return {};
  });
  stub(prisma, '$transaction', async (callback) => (
    (callback as (transaction: typeof prisma) => Promise<unknown>)(prisma)
  ));

  const response = await fetch(`${baseUrl}/payments/initiate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookieFor() },
    body: JSON.stringify({ orderId: payment.orderId }),
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json() as { data: { payment: { redirectUrl: string } } }).data.payment.redirectUrl, 'https://checkout.monime.io/winning-session');
  // The losing session is cancelled at Monime, and the cancellation is recorded. No session is stored for it.
  assert.deepEqual(monimeCalls.filter((call) => call.method === 'DELETE'), [
    { method: 'DELETE', url: 'https://api.monime.io/v1/checkout-sessions/chk-losing-session' },
  ]);
  assert.deepEqual(eventTypes, ['MONIME_LOSING_CHECKOUT_SESSION_CANCELLED']);
});

test('a losing checkout session that Monime refuses to cancel is recorded, and the customer still gets the stored session', async () => {
  const payment = {
    id: 'payment-monime-1',
    orderId: 'order-test-1',
    provider: 'monime',
    transactionRef: 'MONIME-test-ref',
    amount: { toString: () => '20251.00' },
    currency: 'SLE',
    status: 'PENDING',
    providerSessionId: null,
    payload: null,
  };
  const eventTypes: string[] = [];
  stub(prisma.user, 'findUnique', async () => ({ ...testUser, isActive: true }));
  stub(prisma.order, 'findFirst', async () => ({ id: payment.orderId, userId: testUser.id, status: 'PENDING', payment }));
  stub(globalThis, 'fetch', async (input, init) => {
    if (String(input).startsWith('https://api.monime.io/')) {
      if (init?.method === 'DELETE') {
        // Monime refuses once the session is no longer cancellable.
        return new Response(JSON.stringify({ success: false, messages: ['not cancellable'] }), { status: 409, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        success: true,
        result: { id: 'chk-losing-session', status: 'pending', redirectUrl: 'https://checkout.monime.io/losing-session' },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return httpFetch(input, init);
  });
  stub(prisma.payment, 'updateMany', async () => ({ count: 0 }));
  stub(prisma.payment, 'findUniqueOrThrow', async () => ({
    ...payment,
    providerSessionId: 'chk-winning-session',
    payload: JSON.stringify({ redirectUrl: 'https://checkout.monime.io/winning-session' }),
  }));
  stub(prisma.paymentEvent, 'create', async (argument) => {
    eventTypes.push((argument as { data: { eventType: string } }).data.eventType);
    return {};
  });
  stub(prisma, '$transaction', async (callback) => (
    (callback as (transaction: typeof prisma) => Promise<unknown>)(prisma)
  ));

  const response = await fetch(`${baseUrl}/payments/initiate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookieFor() },
    body: JSON.stringify({ orderId: payment.orderId }),
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json() as { data: { payment: { redirectUrl: string } } }).data.payment.redirectUrl, 'https://checkout.monime.io/winning-session');
  assert.deepEqual(eventTypes, ['MONIME_LOSING_CHECKOUT_SESSION_CANCEL_FAILED']);
});

test('a cancellation that wins the status race restocks from the variant mirror, not by delta', async () => {
  let mirrorUpdate: Record<string, unknown> | undefined;
  stub(prisma.order, 'findUnique', async () => ({
    id: 'order-test-1',
    status: 'PENDING',
    paymentStatus: 'PENDING',
    paymentMethod: 'CASH_ON_DELIVERY',
    items: [{ productId: 'product-test-1', variantId: 'variant-test-1', quantity: 2 }],
  }));
  stub(prisma.order, 'updateMany', async () => ({ count: 1 }));
  stub(prisma.productVariant, 'findUnique', async () => ({ id: 'variant-test-1', isDefault: true }));
  stub(prisma.productVariant, 'update', async () => ({}));
  stub(prisma.productVariant, 'findFirst', async () => ({ stock: 7, price: '125.50', sku: 'RICE-001' }));
  stub(prisma.product, 'update', async (argument) => { mirrorUpdate = argument as Record<string, unknown>; return {}; });
  stub(prisma.inventoryMovement, 'create', async () => ({}));
  stub(prisma.order, 'update', async (argument) => ({
    id: 'order-test-1', status: (argument as { data: { status: string } }).data.status, userId: testUser.id, email: null,
  }));
  stub(prisma.notification, 'create', async () => ({}));
  stub(prisma.auditLog, 'create', async () => ({}));
  stub(prisma, '$transaction', async (callback) => (
    (callback as (transaction: typeof prisma) => Promise<unknown>)(prisma)
  ));
  await updateOrderStatus('order-test-1', 'CANCELLED', 'staff-test-1');
  assert.deepEqual(mirrorUpdate?.where, { id: 'product-test-1' });
  assert.deepEqual(mirrorUpdate?.data, { stock: 7, price: '125.50', sku: 'RICE-001' });
});

test('inventory adjustments keep the product stock mirror equal to the default variant', async () => {
  let variantStock = 4;
  let mirrorUpdate: Record<string, unknown> | undefined;
  stub(prisma.user, 'findUnique', async () => ({ ...testUser, role: 'STAFF', isActive: true }));
  stub(prisma.productVariant, 'findFirst', async () => ({
    id: 'variant-test-1', productId: 'product-test-1', name: 'Standard', sku: 'RICE-001',
    price: '125.50', stock: variantStock, isDefault: true,
  }));
  stub(prisma.productVariant, 'updateMany', async (argument) => {
    variantStock += (argument as { data: { stock: { increment: number } } }).data.stock.increment;
    return { count: 1 };
  });
  stub(prisma.product, 'update', async (argument) => { mirrorUpdate = argument as Record<string, unknown>; return {}; });
  stub(prisma.inventoryMovement, 'create', async () => ({}));
  stub(prisma.product, 'findUniqueOrThrow', async () => ({ id: 'product-test-1', name: 'Test Rice', sku: 'RICE-001' }));
  stub(prisma.auditLog, 'create', async () => ({}));
  stub(prisma, '$transaction', async (callback) => (
    (callback as (transaction: typeof prisma) => Promise<unknown>)(prisma)
  ));
  const response = await fetch(`${baseUrl}/admin/inventory/adjustments`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookieFor('STAFF') },
    body: JSON.stringify({ productId: 'product-test-1', variantId: 'variant-test-1', quantity: 3, reason: 'Stock count correction' }),
  });
  assert.equal(response.status, 201);
  assert.deepEqual(mirrorUpdate?.data, { stock: 7, price: '125.50', sku: 'RICE-001' });
});

test('catalog sorting adds a unique id tiebreaker so paging is stable', async () => {
  let orderBy: unknown;
  stub(prisma.product, 'findMany', async (argument) => {
    orderBy = (argument as { orderBy: unknown }).orderBy;
    return [];
  });
  stub(prisma.product, 'count', async () => 0);
  const response = await fetch(`${baseUrl}/products?sort=price-asc&page=2`);
  assert.equal(response.status, 200);
  assert.deepEqual(orderBy, [{ price: 'asc' }, { id: 'asc' }]);
});

test('public catalog responses expose only storefront fields, not provenance or operations data', async () => {
  const decimal = (value: string) => ({ toString: () => value });
  stub(prisma.product, 'findFirst', async () => ({
    id: 'product-test-1',
    name: 'Test Rice',
    brand: 'Test Brand',
    slug: 'test-rice',
    description: 'Long grain rice',
    sku: 'PRODUCT-SKU',
    price: decimal('125.50'),
    compareAtPrice: null,
    stock: 9,
    imageStatus: 'APPROVED',
    imageUrl: 'https://images.example.test/rice.jpg',
    thumbnailUrl: 'https://images.example.test/rice-thumb.jpg',
    altText: 'Rice package',
    attribution: 'Photo credit: Example Photographer, CC BY-SA 4.0',
    sourcePageUrl: 'https://source.example.test/rice',
    license: 'internal licence note',
    imageSource: 'admin-uploaded-cloudinary',
    cloudinaryPublicId: 'monoprix/products/internal-public-id',
    reviewedAt: new Date('2026-01-01T00:00:00Z'),
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-02T00:00:00Z'),
    categoryId: 'category-test-1',
    category: { id: 'category-test-1', name: 'Pantry', slug: 'pantry' },
    variants: [{
      id: 'variant-test-1',
      productId: 'product-test-1',
      name: '1 kg',
      quantity: decimal('1'),
      unit: 'kg',
      sku: 'RICE-001-1KG',
      price: decimal('125.50'),
      stock: 9,
      isActive: true,
      isDefault: true,
      createdAt: new Date('2026-01-01T00:00:00Z'),
    }],
    productImages: [{
      id: 'image-test-1',
      productId: 'product-test-1',
      imageUrl: 'https://images.example.test/rice.jpg',
      altText: 'Rice package',
      isPrimary: true,
      order: 0,
      createdAt: new Date('2026-01-01T00:00:00Z'),
    }],
  }));
  const response = await fetch(`${baseUrl}/products/slug/test-rice`);
  assert.equal(response.status, 200);
  const product = (await response.json() as { data: { product: Record<string, unknown> } }).data.product;
  for (const internal of ['license', 'imageSource', 'cloudinaryPublicId', 'reviewedAt', 'createdAt', 'updatedAt', 'categoryId']) {
    assert.equal(internal in product, false, `${internal} must not be public`);
  }
  assert.equal('productId' in (product.variants as Array<Record<string, unknown>>)[0], false);
  // Fields the storefront and attribution rely on remain present.
  assert.equal(product.attribution, 'Photo credit: Example Photographer, CC BY-SA 4.0');
  assert.equal(product.sourcePageUrl, 'https://source.example.test/rice');
  assert.equal(product.sku, 'RICE-001-1KG');
  assert.equal(product.price, '125.50');
  assert.equal(product.stock, 9);
});

test('the store config exposes the delivery fee that the order total is computed with', async () => {
  const response = await fetch(`${baseUrl}/store/config`);
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json() as { data: unknown }).data, { currency: 'SLE', deliveryFee: DEFAULT_DELIVERY_FEE });
});

test('a cart line for an inactive product or package cannot be raised, but can still be lowered or removed', async () => {
  const product = { id: 'product-test-1', name: 'Test Rice', isActive: false };
  const variant = { id: 'variant-test-1', name: '1 kg', stock: 9, isActive: true };
  const cartItem: Record<string, unknown> = { id: 'cart-item-test-1', quantity: 2, product, variant };
  let deletes = 0;
  stub(prisma.user, 'findUnique', async () => ({ ...testUser, isActive: true }));
  stub(prisma.cartItem, 'findFirst', async () => cartItem);
  stub(prisma.cartItem, 'update', async () => ({}));
  stub(prisma.cartItem, 'delete', async () => { deletes += 1; return {}; });
  stub(prisma.cart, 'upsert', async () => ({ id: 'cart-test-1', userId: testUser.id, items: [] }));
  const patch = (quantity: number) => fetch(`${baseUrl}/cart/items/cart-item-test-1`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: cookieFor() },
    body: JSON.stringify({ quantity }),
  });

  const raised = await patch(3);
  assert.equal(raised.status, 404);
  assert.equal((await raised.json() as { code: string }).code, 'PRODUCT_NOT_FOUND');

  product.isActive = true;
  variant.isActive = false;
  const raisedInactivePackage = await patch(3);
  assert.equal(raisedInactivePackage.status, 404);
  assert.equal((await raisedInactivePackage.json() as { code: string }).code, 'VARIANT_NOT_FOUND');

  // Removing the line is still allowed, even though the product is no longer on sale.
  variant.isActive = true;
  product.isActive = false;
  const removed = await patch(0);
  assert.equal(removed.status, 200);
  assert.equal(deletes, 1);
});

test('admin lists break ties on a unique id, so the same rows come back in the same order on every request', async () => {
  const orderByByList: Record<string, unknown> = {};
  stub(prisma.user, 'findUnique', async () => ({ ...testUser, role: 'ADMIN', isActive: true }));
  stub(prisma.productVariant, 'findMany', async (argument) => {
    orderByByList.inventory = (argument as { orderBy: unknown }).orderBy;
    return [];
  });
  stub(prisma.inventoryMovement, 'findMany', async (argument) => {
    orderByByList.movements = (argument as { orderBy: unknown }).orderBy;
    return [];
  });
  stub(prisma.user, 'findMany', async (argument) => {
    orderByByList.users = (argument as { orderBy: unknown }).orderBy;
    return [];
  });
  stub(prisma.auditLog, 'findMany', async (argument) => {
    orderByByList.audit = (argument as { orderBy: unknown }).orderBy;
    return [];
  });
  for (const path of ['/admin/inventory', '/admin/inventory/movements', '/admin/users', '/admin/audit-logs']) {
    const response = await fetch(`${baseUrl}${path}`, { headers: { Cookie: cookieFor('ADMIN') } });
    assert.equal(response.status, 200, path);
  }
  for (const [name, orderBy] of Object.entries(orderByByList)) {
    assert.ok(Array.isArray(orderBy) && orderBy.some((clause) => 'id' in (clause as object)), `${name} has no id tiebreaker`);
  }
});

test('a price-only product edit does not write stock back, so a concurrent stock change survives', async () => {
  // The database row already holds 9, after a concurrent adjustment. This request's snapshot still says 5.
  const variantRow: Record<string, unknown> = {
    id: 'variant-test-1', productId: 'product-test-1', sku: 'RICE-001', name: 'Standard', quantity: '1', unit: 'item',
    price: '12.34', stock: 9, isActive: true, isDefault: true,
  };
  const product = { id: 'product-test-1', sku: 'RICE-001', name: 'Test Rice', slug: 'test-rice', price: '12.34', stock: 5, isActive: true, variants: [{ ...variantRow, stock: 5 }] };
  const variantWrites: Array<Record<string, unknown>> = [];
  let mirrorData: Record<string, unknown> | undefined;
  stub(prisma.user, 'findUnique', async () => ({ ...testUser, role: 'STAFF', isActive: true }));
  stub(prisma.product, 'findUnique', async () => product);
  stub(prisma.productVariant, 'findMany', async () => [{ ...variantRow }]);
  stub(prisma.productVariant, 'findFirst', async () => ({ ...variantRow }));
  stub(prisma.productVariant, 'update', async (argument) => {
    const data = (argument as { data: Record<string, unknown> }).data;
    variantWrites.push(data);
    Object.assign(variantRow, data);
    return {};
  });
  stub(prisma.productVariant, 'updateMany', async () => { throw new Error('a price-only edit must not compare-and-set stock'); });
  stub(prisma.product, 'update', async (argument) => {
    const data = (argument as { data: Record<string, unknown> }).data;
    if ('stock' in data) mirrorData = data;
    return { ...product, ...data };
  });
  stub(prisma.inventoryMovement, 'create', async () => { throw new Error('no stock movement for a price-only edit'); });
  stub(prisma.auditLog, 'create', async () => ({}));
  stub(prisma, '$transaction', async (callback) => (callback as (transaction: typeof prisma) => Promise<unknown>)(prisma));

  const response = await fetch(`${baseUrl}/admin/products/${product.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: cookieFor('STAFF') },
    body: JSON.stringify({ price: '15.00' }),
  });
  assert.equal(response.status, 200);
  assert.equal(variantWrites.length, 1);
  assert.equal('stock' in variantWrites[0], false, 'the variant write must not carry a stock value');
  assert.equal((variantWrites[0].price as { toString(): string }).toString(), '15');
  // The product copy follows the variant's current stock (9), not the stale value (5).
  assert.equal(mirrorData?.stock, 9);
  assert.equal((mirrorData?.price as { toString(): string }).toString(), '15');
});

test('a stock edit that races a concurrent stock change is rejected with 409 and writes nothing', async () => {
  const variantRow: Record<string, unknown> = {
    id: 'variant-test-1', productId: 'product-test-1', sku: 'RICE-001', name: 'Standard', quantity: '1', unit: 'item',
    price: '12.34', stock: 5, isActive: true, isDefault: true,
  };
  const product = { id: 'product-test-1', sku: 'RICE-001', name: 'Test Rice', slug: 'test-rice', price: '12.34', stock: 5, isActive: true, variants: [{ ...variantRow }] };
  let productUpdates = 0;
  let movements = 0;
  stub(prisma.user, 'findUnique', async () => ({ ...testUser, role: 'STAFF', isActive: true }));
  stub(prisma.product, 'findUnique', async () => product);
  stub(prisma.productVariant, 'findMany', async () => [{ ...variantRow }]);
  // The conditional write matches no row, because the stock moved after this request read it.
  stub(prisma.productVariant, 'updateMany', async () => ({ count: 0 }));
  stub(prisma.product, 'update', async () => { productUpdates += 1; return product; });
  stub(prisma.inventoryMovement, 'create', async () => { movements += 1; return {}; });
  stub(prisma.auditLog, 'create', async () => ({}));
  stub(prisma, '$transaction', async (callback) => (callback as (transaction: typeof prisma) => Promise<unknown>)(prisma));

  const response = await fetch(`${baseUrl}/admin/products/${product.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: cookieFor('STAFF') },
    body: JSON.stringify({ stock: 7 }),
  });
  assert.equal(response.status, 409);
  assert.equal((await response.json() as { code: string }).code, 'STOCK_CHANGED');
  assert.equal(productUpdates, 0);
  assert.equal(movements, 0);
});

test('product creation validates required fields and returns field-level details', async () => {
  stub(prisma.user, 'findUnique', async () => ({ ...testUser, role: 'ADMIN', isActive: true }));

  // Missing name, price, SKU, etc.
  const invalidResponse = await fetch(`${baseUrl}/admin/products`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookieFor('ADMIN') },
    body: JSON.stringify({
      name: '',
      sku: '',
      categoryId: '',
      price: '-10.00',
      stock: -5,
      description: 'hi',
    }),
  });

  assert.equal(invalidResponse.status, 400);
  const result = await invalidResponse.json() as { error: string; code: string; details: Array<{ path: string; message: string }> };
  assert.equal(result.code, 'VALIDATION_ERROR');
  assert.ok(Array.isArray(result.details));
  assert.ok(result.details.some((d) => d.path === 'name'));
  assert.ok(result.details.some((d) => d.path === 'sku'));
  assert.ok(result.details.some((d) => d.path === 'categoryId'));
  assert.ok(result.details.some((d) => d.path === 'price'));
  assert.ok(result.details.some((d) => d.path === 'stock'));
});

test('product creation translates duplicate SKU unique constraint to 409 conflict with field path', async () => {
  stub(prisma.user, 'findUnique', async () => ({ ...testUser, role: 'ADMIN', isActive: true }));
  stub(prisma.category, 'findUnique', async () => ({ id: 'cat-1', name: 'Pantry' }));
  stub(prisma, '$transaction', async () => {
    const error = new Prisma.PrismaClientKnownRequestError('Unique constraint failed on the fields: (`sku`)', {
      code: 'P2002',
      clientVersion: '5.22.0',
      meta: { target: ['sku'] },
    });
    throw error;
  });

  const response = await fetch(`${baseUrl}/admin/products`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookieFor('ADMIN') },
    body: JSON.stringify({
      name: 'Duplicate Rice',
      sku: 'DUPLICATE-SKU',
      categoryId: 'cat-1',
      price: '15.00',
      stock: 10,
      description: 'Test pantry description.',
      imageUrl: 'https://images.example.test/rice.jpg',
      altText: 'Alt text',
      imageSource: 'test',
      license: 'MIT License',
      variants: [{
        name: 'Standard',
        quantity: '1',
        unit: 'kg',
        sku: 'DUPLICATE-SKU',
        price: '15.00',
        stock: 10,
        isActive: true,
        isDefault: true,
      }],
    }),
  });

  assert.equal(response.status, 409);
  const result = await response.json() as { error: string; code: string; details: Array<{ path: string; message: string }> };
  assert.equal(result.code, 'CONFLICT');
  assert.equal(result.error, 'This SKU is already assigned to another product.');
  assert.equal(result.details[0]?.path, 'sku');
});
