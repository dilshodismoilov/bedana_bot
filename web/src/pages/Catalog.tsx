import { Link, useLocation } from 'wouter-preact';
import type { Me, Product } from '../../../shared/types.ts';
import { useApi } from '../api.ts';
import { cart, cartLines, discountPercent, linesTotal, saleOptions, setQty } from '../cart.ts';
import { money } from '../format.ts';
import { query, search } from '../search.ts';
import { DiscountBadge, Icon, MainButton, QtyInput, Status, UnitPrice } from '../ui.tsx';

export function Catalog() {
  const [, navigate] = useLocation();
  const products = useApi<Product[]>('/products');
  const me = useApi<Me>('/me');

  const lines = cartLines(products.data ?? []);
  const found = search(products.data ?? [], query.value);

  return (
    <div class="page">
      <header class="toolbar">
        {!!products.data?.length && <SearchField />}
        {!!me.data?.ordersCount && (
          <Link href="/orders" class="icon-button" aria-label="Buyurtmalarim">
            <Icon name="receipt" />
          </Link>
        )}
        {me.data?.isAdmin && (
          <Link href="/admin" class="icon-button" aria-label="Boshqaruv">
            <Icon name="settings" />
          </Link>
        )}
      </header>

      {!products.data ? (
        <Status error={products.error} />
      ) : products.data.length === 0 ? (
        <Status>
          <div class="empty">
            <Icon name="box" />
            <div class="empty-title">Hozircha mahsulot yo'q</div>
            <div>Tez orada qo'shiladi</div>
          </div>
        </Status>
      ) : found.length === 0 ? (
        <Status>
          <div class="empty">
            <Icon name="search" />
            <div class="empty-title">Hech narsa topilmadi</div>
          </div>
        </Status>
      ) : (
        <div class="grid">
          {found.map((p) => (
            <ProductCard key={p.id} product={p} />
          ))}
        </div>
      )}

      {products.data?.length === 0 && me.data?.isAdmin && (
        <MainButton text="Yangi mahsulot" onClick={() => navigate('/admin/products/new')} />
      )}
      {lines.length > 0 && <MainButton text={`Savat · ${money(linesTotal(lines))}`} onClick={() => navigate('/cart')} />}
    </div>
  );
}

function ProductCard({ product }: { product: Product }) {
  const options = saleOptions(product);
  const inCart = options.some((o) => cart.value[o.key]);
  return (
    <div class="card product">
      <Link href={`/products/${product.id}`} class="product-link">
        <img src={product.images[0]} alt="" loading="lazy" />
        <DiscountBadge percent={discountPercent(options)} />
        {inCart && (
          <span class="cart-badge">
            <Icon name="check" />
          </span>
        )}
      </Link>
      <div class="product-body">
        <Link href={`/products/${product.id}`} class="product-name">
          {product.name}
        </Link>
        {options.map((o) => (
          <div class="product-option" key={o.key}>
            <UnitPrice stacked value={o.price} oldPrice={o.oldPrice} unit={o.unit} packSize={product.pack?.size} />
            <QtyInput qty={cart.value[o.key] ?? 0} unit={o.unit} onChange={(n) => setQty(o.key, n)} />
          </div>
        ))}
      </div>
    </div>
  );
}

/** Filters the catalog as it is typed; the × empties it. */
function SearchField() {
  return (
    <form
      class="search"
      role="search"
      onSubmit={(e) => {
        e.preventDefault();
        (e.currentTarget.querySelector('input') as HTMLInputElement).blur(); // Enter closes the keyboard
      }}
    >
      <Icon name="search" />
      <input type="search" enterKeyHint="search" placeholder="Qidirish" aria-label="Qidirish" value={query.value} onInput={(e) => (query.value = e.currentTarget.value)} />
      {query.value && (
        <button type="button" aria-label="Tozalash" onClick={() => (query.value = '')}>
          <Icon name="close" />
        </button>
      )}
    </form>
  );
}
