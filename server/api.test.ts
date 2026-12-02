// End-to-end API tests against a throwaway database. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DEV = '1';
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'shop-test-'));
process.env.BOT_TOKEN = '';
process.env.GROUP_ID = '';

const { app } = await import('./app.ts');
const { checkInitData, verifyInitData } = await import('./auth.ts');
const { setUserLocation } = await import('./store.ts');

// A delivery order goes to the location the customer sent in the bot chat (bot.ts). These customers have sent one.
const HERE = { lat: 41.3, lng: 69.24 };
for (const id of [1, 7]) setUserLocation(id, HERE);

const call = async (method: string, path: string, body?: unknown) => {
  const init: RequestInit = { method };
  if (body instanceof FormData) init.body = body;
  else if (body) {
    init.body = JSON.stringify(body);
    init.headers = { 'content-type': 'application/json' };
  }
  const res = await app.request(`/api${path}`, init);
  return { status: res.status, body: (await res.json()) as any };
};

const photo = () => new File([new Uint8Array([1, 2, 3])], 'a.jpg', { type: 'image/jpeg' });

/** `images`: a new file per `'new'`, or a URL the product already has. */
const productForm = (name: string, price: number, images: ('new' | string)[] = ['new'], description = '', unit = 'piece', pack = ['', '', '']) => {
  const f = new FormData();
  f.set('name', name);
  f.set('price', price ? String(price) : ''); // 0: no price per piece
  f.set('unit', unit);
  f.set('packSize', pack[0]);
  f.set('packPrice', pack[1]);
  if (pack[2]) f.set('packUnit', pack[2]);
  f.set('description', description);
  for (const i of images) f.append('images', i === 'new' ? photo() : i);
  return f;
};

test('product CRUD, order with server-side pricing, paid toggle', async () => {
  const created = await call('POST', '/products', productForm('Bedana tuxumi', 1500));
  assert.equal(created.status, 201);
  assert.equal(created.body.images.length, 1);
  assert.match(created.body.images[0], /^\/uploads\/.+\.jpg$/);
  assert.equal((await app.request(created.body.images[0])).status, 200);

  assert.equal((await call('POST', '/products', productForm('No image', 10, []))).status, 400);

  const updated = await call('PUT', `/products/${created.body.id}`, productForm('Bedana tuxumi', 1600, created.body.images));
  assert.equal(updated.body.price, 1600);
  assert.deepEqual(updated.body.images, created.body.images);
  assert.deepEqual(Object.keys(created.body).sort(), ['description', 'discountPrice', 'id', 'images', 'name', 'onSale', 'pack', 'price', 'unit'], 'no internal fields leak');

  const order = await call('POST', '/orders', {
    name: 'Ali',
    phone: '+998 90 123 45 67',
    fulfillment: 'delivery_tashkent',
    items: [{ productId: created.body.id, qty: 30 }],
  });
  assert.equal(order.status, 201);
  assert.equal(order.body.total, 48000);
  assert.deepEqual(order.body.items, [{ productId: created.body.id, name: 'Bedana tuxumi', price: 1600, unit: 'piece', qty: 30 }]);

  const me = await call('GET', '/me');
  assert.deepEqual(me.body, { isAdmin: true, ordersCount: 1, contact: { name: 'Ali', phone: '+998 90 123 45 67', fulfillment: 'delivery_tashkent' }, location: HERE });
  assert.deepEqual(order.body.location, HERE);

  const paid = await call('PUT', `/orders/${order.body.id}/paid`, { paid: true });
  assert.ok(paid.body.paidAt);

  // Deleting a product keeps the order's snapshot.
  assert.equal((await call('DELETE', `/products/${created.body.id}`)).status, 200);
  const after = await call('GET', `/orders/${order.body.id}`);
  assert.equal(after.body.items[0].productId, null);
  assert.equal(after.body.items[0].name, 'Bedana tuxumi');

  const stale = await call('POST', '/orders', { name: 'A', phone: '1', fulfillment: 'delivery_tashkent', items: [{ productId: created.body.id, qty: 1 }] });
  assert.equal(stale.status, 400);
});

test('products sold by the kilogram take 100 g steps; pieces stay whole', async () => {
  const meat = await call('POST', '/products', productForm("Bedana go'shti", 85_000, ['new'], '', 'kg'));
  assert.equal(meat.body.unit, 'kg');
  const eggs = await call('POST', '/products', productForm('Tuxum', 1500));
  assert.equal(eggs.body.unit, 'piece');
  assert.equal((await call('POST', '/products', productForm('X', 1, ['new'], '', 'litr'))).status, 400);

  const place = (items: { productId: number; qty: unknown }[]) => call('POST', '/orders', { name: 'A', phone: '1', fulfillment: 'delivery_tashkent', items });
  const order = await place([
    { productId: meat.body.id, qty: 1.5 },
    { productId: eggs.body.id, qty: 10 },
  ]);
  assert.equal(order.status, 201);
  assert.equal(order.body.total, 85_000 * 1.5 + 15_000);
  assert.deepEqual(
    order.body.items.map((i: any) => [i.unit, i.qty]),
    [['kg', 1.5], ['piece', 10]],
  );

  // A half so'm is rounded per line.
  const odd = await call('POST', '/products', productForm('Odd', 1235, ['new'], '', 'kg'));
  assert.equal((await place([{ productId: odd.body.id, qty: 0.3 }])).body.total, 371); // 370.5

  for (const [productId, qty] of [
    [eggs.body.id, 1.5],
    [meat.body.id, 1.25],
    [meat.body.id, 0],
    [meat.body.id, '2'],
  ] as const) {
    assert.equal((await place([{ productId, qty }])).status, 400, `${qty} of ${productId}`);
  }

  // Order items keep the unit they were sold in after the product changes.
  await call('PUT', `/products/${meat.body.id}`, productForm("Bedana go'shti", 85_000, meat.body.images));
  assert.deepEqual((await call('GET', `/orders/${order.body.id}`)).body.items[0].unit, 'kg');
});

test('packs: own price, whole packs only, only for products sold by the piece', async () => {
  const quail = await call('POST', '/products', productForm("Bedana go'shti", 7_000, ['new'], '', 'piece', ['10', '65000']));
  assert.deepEqual(quail.body.pack, { size: 10, price: 65_000, unit: 'pack', discountPrice: null }, 'a pack is a pachka unless chosen otherwise');
  assert.equal((await call('POST', '/products', productForm('X', 1, ['new'], '', 'piece', ['10', '']))).status, 400, 'pack without a price');
  const kg = await call('POST', '/products', productForm('Y', 1, ['new'], '', 'kg', ['10', '5']));
  assert.equal(kg.body.pack, null, 'kg products have no pack');

  const place = (items: object[]) => call('POST', '/orders', { name: 'A', phone: '1', fulfillment: 'delivery_tashkent', items });
  const order = await place([
    { productId: quail.body.id, qty: 2, pack: true },
    { productId: quail.body.id, qty: 3 },
  ]);
  assert.equal(order.status, 201);
  assert.equal(order.body.total, 2 * 65_000 + 3 * 7_000);
  assert.deepEqual(
    order.body.items.map((i: any) => [i.unit, i.qty, i.price]),
    [['pack', 2, 65_000], ['piece', 3, 7_000]],
  );
  assert.equal((await place([{ productId: quail.body.id, qty: 1.5, pack: true }])).status, 400, 'whole packs only');
  assert.equal((await place([{ productId: kg.body.id, qty: 1, pack: true }])).status, 400, 'no pack to sell');

  // No price per piece: sold only in packs.
  const packOnly = await call('POST', '/products', productForm('Faqat pachka', 0, ['new'], '', 'piece', ['10', '70000']));
  assert.equal(packOnly.status, 201);
  assert.equal(packOnly.body.price, null);
  assert.equal((await place([{ productId: packOnly.body.id, qty: 1, pack: true }])).body.total, 70_000);
  assert.equal((await place([{ productId: packOnly.body.id, qty: 10 }])).status, 400, 'no single pieces');
  assert.equal((await call('POST', '/products', productForm('Z', 0))).status, 400, 'no price and no pack');

  // Removing the pack keeps the product; past orders keep their pack lines.
  const noPack = await call('PUT', `/products/${quail.body.id}`, productForm("Bedana go'shti", 7_000, quail.body.images));
  assert.equal(noPack.body.pack, null);
  assert.equal((await call('GET', `/orders/${order.body.id}`)).body.items[0].unit, 'pack');
});

test('the admin switches each way to buy on or off; a switched-off way keeps its price', async () => {
  const form = (sellUnit: string, sellPack: string, price = '1500', pack = ['30', '40000']) => {
    const f = productForm('Tuxum', 0, ['new'], '', 'piece', pack);
    f.set('price', price);
    f.set('sellUnit', sellUnit);
    f.set('sellPack', sellPack);
    return f;
  };
  const place = (pack: boolean) =>
    call('POST', '/orders', { name: 'Ali', phone: '+998901234567', fulfillment: 'delivery_tashkent', items: [{ productId: eggs.body.id, qty: 1, pack }] });

  const eggs = await call('POST', '/products', form('1', '0'));
  assert.deepEqual([eggs.body.price, eggs.body.pack?.price, eggs.body.onSale], [1500, 40_000, { unit: true, pack: false }]);
  assert.equal((await place(true)).status, 400, 'pack switched off');
  assert.equal((await place(false)).status, 201);

  const packOnly = await call('PUT', `/products/${eggs.body.id}`, form('0', '1', '1500', ['30', '40000']));
  assert.deepEqual([packOnly.body.price, packOnly.body.onSale], [1500, { unit: false, pack: true }], 'the piece price is kept');
  assert.equal((await place(false)).status, 400, 'pieces switched off');
  assert.equal((await place(true)).body.total, 40_000);

  // A switched-off way may be left empty or half-filled; a switched-on one must be complete; one must be on.
  assert.equal((await call('PUT', `/products/${eggs.body.id}`, form('1', '0', '1500', ['30', '']))).body.pack, null);
  assert.equal((await call('PUT', `/products/${eggs.body.id}`, form('0', '1', '', ['30', '']))).status, 400);
  assert.equal((await call('PUT', `/products/${eggs.body.id}`, form('0', '0'))).status, 400);
  const kg = await call('PUT', `/products/${eggs.body.id}`, (() => { const f = form('0', '1'); f.set('unit', 'kg'); return f; })());
  assert.deepEqual([kg.body.pack, kg.body.onSale], [null, { unit: true, pack: false }], 'a kg product is always sold per kg');
});

test('a discounted price is what the customer pays, per unit and per pack', async () => {
  const form = (discountPrice: string, packDiscountPrice: string) => {
    const f = productForm('Tuxum', 2_000, ['new'], '', 'piece', ['10', '18000']);
    f.set('discountPrice', discountPrice);
    f.set('packDiscountPrice', packDiscountPrice);
    return f;
  };
  const eggs = await call('POST', '/products', form('1500', '15000'));
  assert.deepEqual([eggs.body.price, eggs.body.discountPrice, eggs.body.pack.price, eggs.body.pack.discountPrice], [2_000, 1_500, 18_000, 15_000]);

  const order = await call('POST', '/orders', {
    name: 'Ali',
    phone: '+998901234567',
    fulfillment: 'delivery_tashkent',
    items: [{ productId: eggs.body.id, qty: 3 }, { productId: eggs.body.id, qty: 2, pack: true }],
  });
  assert.deepEqual(order.body.items.map((i: any) => i.price), [1_500, 15_000], 'items keep the price charged');
  assert.equal(order.body.total, 3 * 1_500 + 2 * 15_000);

  assert.equal((await call('POST', '/products', form('2000', ''))).status, 400, 'not below the price');
  assert.equal((await call('POST', '/products', form('', '18000'))).status, 400, 'not below the pack price');
  const none = await call('PUT', `/products/${eggs.body.id}`, form('', ''));
  assert.deepEqual([none.body.discountPrice, none.body.pack.discountPrice], [null, null], 'emptied: no discount');
});

test('a pack can be called korobka: same rules, its own word in orders and messages', async () => {
  const eggs = await call('POST', '/products', productForm('Tuxum', 1_600, ['new'], '', 'piece', ['30', '45000', 'box']));
  assert.equal(eggs.status, 201);
  assert.deepEqual(eggs.body.pack, { size: 30, price: 45_000, unit: 'box', discountPrice: null });
  const bad = await call('POST', '/products', productForm('X', 1, ['new'], '', 'piece', ['30', '', 'box']));
  assert.equal(bad.body.error, 'Korobka narxini kiriting');

  const order = await call('POST', '/orders', {
    name: 'A',
    phone: '1',
    fulfillment: 'delivery_tashkent',
    items: [{ productId: eggs.body.id, qty: 2, pack: true }],
  });
  assert.equal(order.status, 201);
  assert.deepEqual(order.body.items.map((i: any) => [i.unit, i.qty, i.price]), [['box', 2, 45_000]]);
  const { customerMessage, orderMessage } = await import('./telegram.ts');
  assert.ok(orderMessage(order.body).text.includes('Tuxum: 2 korobka × 45 000'), 'group message');
  assert.ok(customerMessage(order.body).text.includes('Tuxum (2 korobka)'), 'customer message');

  // Switching back to pachka keeps past orders as korobka.
  const renamed = await call('PUT', `/products/${eggs.body.id}`, productForm('Tuxum', 1_600, eggs.body.images, '', 'piece', ['30', '45000', 'pack']));
  assert.equal(renamed.body.pack.unit, 'pack');
  assert.equal((await call('GET', `/orders/${order.body.id}`)).body.items[0].unit, 'box');
});

test('product gallery: add, reorder and remove photos; description', async () => {
  const p = await call('POST', '/products', productForm('Bedana', 100, ['new', 'new', 'new'], '  Yangi\r\ntuxum  '));
  assert.equal(p.status, 201);
  assert.equal(p.body.description, 'Yangi\ntuxum', 'trimmed, line breaks normalized');
  const [a, b, c] = p.body.images;
  assert.equal(new Set(p.body.images).size, 3);

  // Move the last photo first, drop the middle one, add a new one at the end.
  const edited = await call('PUT', `/products/${p.body.id}`, productForm('Bedana', 100, [c, a, 'new']));
  assert.equal(edited.status, 200);
  assert.deepEqual(edited.body.images.slice(0, 2), [c, a]);
  assert.equal(edited.body.images.length, 3);
  assert.equal((await app.request(b)).status, 404, 'removed photo is deleted from disk');

  const update = (images: string[]) => call('PUT', `/products/${p.body.id}`, productForm('Bedana', 100, images));
  assert.equal((await update([b])).status, 400, 'a photo of the product that was removed');
  assert.equal((await update([a, a])).status, 400, 'the same photo twice');
  assert.equal((await update(['/uploads/../shop.db'])).status, 400, 'not a photo of this product');
  assert.equal((await update(Array(11).fill('new'))).status, 400, 'too many photos');
  assert.deepEqual((await call('GET', '/products')).body.find((x: any) => x.id === p.body.id).images, edited.body.images, 'rejected edits change nothing');

  assert.equal((await call('DELETE', `/products/${p.body.id}`)).status, 200);
  for (const url of edited.body.images) assert.equal((await app.request(url)).status, 404);
});

test('customers cannot use admin endpoints or see other customers orders', async () => {
  const product = await call('POST', '/products', productForm('Tovuq tuxumi', 1800));
  const asCustomer = (id: number) => ({ 'x-dev-user': String(id), 'content-type': 'application/json' });
  const order = await app.request('/api/orders', {
    method: 'POST',
    headers: asCustomer(7),
    body: JSON.stringify({ name: 'A', phone: '+998901234567', fulfillment: 'delivery_tashkent', items: [{ productId: product.body.id, qty: 2, price: 1 }] }),
  });
  const created = (await order.json()) as any;
  assert.equal(created.total, 3600, 'client-sent price is ignored');

  for (const [method, path] of [
    ['GET', '/api/admin/orders'],
    ['PUT', `/api/orders/${created.id}/paid`],
    ['PUT', `/api/orders/${created.id}/completed`],
    ['DELETE', `/api/products/${product.body.id}`],
  ]) {
    const res = await app.request(path, { method, headers: asCustomer(7), body: method === 'PUT' ? '{"paid":true}' : undefined });
    assert.equal(res.status, 403, `${method} ${path}`);
  }
  assert.equal((await app.request(`/api/orders/${created.id}`, { headers: asCustomer(8) })).status, 404);
  assert.equal((await app.request(`/api/orders/${created.id}`, { headers: asCustomer(7) })).status, 200);
});

test('marking an order paid twice keeps the first payment time', async () => {
  const product = await call('POST', '/products', productForm('Bedana', 100));
  const order = await call('POST', '/orders', { name: 'A', phone: '+998901234567', fulfillment: 'delivery_tashkent', items: [{ productId: product.body.id, qty: 1 }] });
  const first = await call('PUT', `/orders/${order.body.id}/paid`, { paid: true });
  await new Promise((r) => setTimeout(r, 5));
  const second = await call('PUT', `/orders/${order.body.id}/paid`, { paid: true });
  assert.equal(second.body.paidAt, first.body.paidAt);
  assert.equal((await call('PUT', `/orders/${order.body.id}/paid`, { paid: false })).body.paidAt, null);
});

test('completed is independent of paid; admin list shows open orders before closed ones', async () => {
  const product = await call('POST', '/products', productForm('Bedana', 100));
  const place = async () =>
    (await call('POST', '/orders', { name: 'A', phone: '+998901234567', fulfillment: 'delivery_tashkent', items: [{ productId: product.body.id, qty: 1 }] })).body;
  const closed = await place();
  const deliveredUnpaid = await place();
  const fresh = await place();

  await call('PUT', `/orders/${closed.id}/paid`, { paid: true });
  const closedNow = await call('PUT', `/orders/${closed.id}/completed`, { completed: true });
  assert.ok(closedNow.body.paidAt && closedNow.body.completedAt);

  const delivered = await call('PUT', `/orders/${deliveredUnpaid.id}/completed`, { completed: true });
  assert.ok(delivered.body.completedAt);
  assert.equal(delivered.body.paidAt, null, 'completing does not mark paid');

  const ids = (await call('GET', '/admin/orders')).body.map((o: any) => o.id);
  const pos = (id: number) => ids.indexOf(id);
  assert.ok(pos(closed.id) > pos(deliveredUnpaid.id) && pos(closed.id) > pos(fresh.id), 'closed order is listed after open ones');

  const undone = await call('PUT', `/orders/${deliveredUnpaid.id}/completed`, { completed: false });
  assert.equal(undone.body.completedAt, null);
  assert.equal((await call('PUT', '/orders/99999/completed', { completed: true })).status, 404);
});

test('order validation', async () => {
  const res = await call('POST', '/orders', { name: '', phone: '1', fulfillment: 'delivery_tashkent', items: [{ productId: 1, qty: 1 }] });
  assert.equal(res.status, 400);
  assert.equal(res.body.error, 'Ismingizni kiriting');

  for (const fulfillment of [undefined, '', 'pickup', 'delivery', 'pickup_tashkent' /* hidden: not offered yet */]) {
    const r = await call('POST', '/orders', { name: 'A', phone: '+998901234567', fulfillment, items: [{ productId: 1, qty: 1 }] });
    assert.equal(r.body.error, 'Olib ketish yoki yetkazib berishni tanlang', String(fulfillment));
  }
});

test('the customer message says where to collect a pickup or where it is delivered', async () => {
  const { customerMessage, orderMessage } = await import('./telegram.ts');
  const product = await call('POST', '/products', productForm("Bedana go'shti", 0, ['new'], '', 'piece', ['10', '70000']));

  const pickup = await call('POST', '/orders', {
    name: 'A',
    phone: '+998901234567',
    fulfillment: 'pickup_fergana',
    items: [{ productId: product.body.id, qty: 1, pack: true }],
  });
  assert.equal(pickup.status, 201);
  assert.equal(pickup.body.fulfillment, 'pickup_fergana');
  assert.equal(pickup.body.location, null);

  const id = pickup.body.id;
  assert.equal(
    customerMessage(pickup.body).text,
    [
      '✅ Buyurtmangiz muvaffaqiyatli qabul qilindi!',
      '',
      `Buyurtma raqami: #${id}`,
      "Mahsulot: Bedana go'shti (1 pachka)",
      "Jami summa: 70 000 so'm",
      '',
      "🏠 O'zim olib ketaman — Farg'ona",
      `📍 Olib ketish manzili: <a href="https://yandex.uz/maps/?pt=71.765691,40.424093&amp;z=17&amp;l=map">Farg'ona filiali</a>`,
      '',
      "🕐 Operatorimiz tez orada (5-10 daqiqa ichida) siz bilan bog'lanib, olib ketish vaqtini va to'lov usulini tasdiqlaydi.",
      '',
      "📞 Savollaringiz bo'lsa: +998 93 976 15 45",
      'Xaridingiz uchun rahmat! 🤝',
    ].join('\n'),
  );
  assert.ok(!orderMessage(pickup.body).text.includes('📍'), 'the group gets no map for a pickup');

  const delivery = await call('POST', '/orders', {
    name: 'A',
    phone: '+998901234567',
    fulfillment: 'delivery_valley',
    location: { lat: 40.38, lng: 71.78 }, // sent by an older app version: ignored, the bot chat one is used
    items: [
      { productId: product.body.id, qty: 2, pack: true },
      { productId: product.body.id, qty: 1, pack: true },
    ],
  });
  assert.deepEqual(delivery.body.location, HERE);
  const text = customerMessage(delivery.body).text;
  for (const part of [
    "Mahsulotlar:\n• Bedana go'shti (2 pachka)\n• Bedana go'shti (1 pachka)\nJami summa: 210 000 so'm",
    "🚚 Yetkazib berish — Farg'ona vodiysi (Farg'ona/Andijon/Namangan)\n📍 Shu manzilga yetkazib beriladi: <a href=\"https://yandex.uz/maps/?pt=69.24,41.3&amp;",
    "🚚 Operatorimiz tez orada (5-10 daqiqa ichida) siz bilan bog'lanib, yetkazib berish vaqtini va to'lov usulini tasdiqlaydi.",
  ]) {
    assert.ok(text.includes(part), part);
  }
  assert.ok(orderMessage(delivery.body).text.includes("Namangan)\n📍 <a href=\"https://yandex.uz/maps/?pt=69.24,41.3&amp;"));
});

test('a delivery order needs a location sent in the bot chat first; it goes to the latest one', async () => {
  const { locationReply, locationRequest } = await import('./telegram.ts');
  const product = await call('POST', '/products', productForm('Tuxum', 1000));
  const as701 = async (method: string, path: string, body?: object) => {
    const r = await app.request(`/api${path}`, { method, headers: { 'content-type': 'application/json', 'x-dev-user': '701' }, body: body && JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as any };
  };
  const place = (fulfillment: string) =>
    as701('POST', '/orders', { name: 'A', phone: '+998901234567', fulfillment, items: [{ productId: product.body.id, qty: 1 }] });

  assert.equal((await as701('GET', '/me')).body.location, null);
  for (const f of ['delivery_tashkent', 'delivery_valley', 'other']) {
    const r = await place(f);
    assert.equal(r.status, 400, f);
    assert.equal(r.body.error, 'Joylashuvni yuboring');
  }
  assert.equal((await place('pickup_fergana')).status, 201, 'a pickup needs none');
  assert.deepEqual((await as701('POST', '/location/request')).body, { chat: null }, 'the bot is off in tests');

  setUserLocation(701, { lat: 41.31, lng: 69.25 }); // what bot.ts does with a location sent in the chat
  assert.deepEqual((await as701('GET', '/me')).body.location, { lat: 41.31, lng: 69.25 });
  const first = await place('other');
  assert.deepEqual(first.body.location, { lat: 41.31, lng: 69.25 });

  setUserLocation(701, { lat: 40.5, lng: 71.7 }); // sending again replaces it
  assert.deepEqual((await place('delivery_valley')).body.location, { lat: 40.5, lng: 71.7 });
  assert.deepEqual((await call('GET', `/orders/${first.body.id}`)).body.location, { lat: 41.31, lng: 69.25 }, 'placed orders keep theirs');

  assert.equal(locationReply({ lat: 40.5, lng: 71.7 }).text, `📍 Manzil saqlandi: <a href="https://yandex.uz/maps/?pt=71.7,40.5&amp;z=17&amp;l=map">Xaritada ko'rish</a>`);
  assert.equal(locationRequest().reply_markup.keyboard[0][0].request_location, true);
});

test('verifyInitData accepts genuine data and rejects tampering/expiry', () => {
  const token = '123:ABC';
  const authDate = 1_700_000_000;
  const fields: Record<string, string> = { auth_date: String(authDate), query_id: 'q', user: JSON.stringify({ id: 42, first_name: 'Ali' }) };
  const check = Object.keys(fields).sort().map((k) => `${k}=${fields[k]}`).join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(token).digest();
  const hash = createHmac('sha256', secret).update(check).digest('hex');
  const initData = new URLSearchParams({ ...fields, hash }).toString();

  const now = authDate * 1000 + 1000;
  assert.equal(verifyInitData(initData, token, now)?.id, 42);
  assert.equal(verifyInitData(initData.replace('Ali', 'Bob'), token, now), null);
  assert.equal(verifyInitData(initData, 'other:TOKEN', now), null);
  assert.equal(verifyInitData(initData, token, now + 2 * 86400_000), null);

  // The log says why a request was refused.
  const problem = (data: string, t = token, at = now) => {
    const r = checkInitData(data, t, at);
    return 'problem' in r ? r.problem : '';
  };
  assert.match(problem(''), /^no Telegram data/);
  assert.match(problem('user=x&auth_date=1'), /^no signature/);
  assert.match(problem(initData, 'other:TOKEN'), /^bad signature/);
  assert.match(problem(initData, token, now + 2 * 86400_000), /^<a href="tg:\/\/user\?id=42">Ali<\/a> <code>42<\/code>: app opened 48 h ago/);
});
