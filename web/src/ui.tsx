// Shared UI pieces. MainButton/BackButton drive Telegram's native controls inside Telegram
// and render HTML fallbacks in a regular browser, so pages never branch on the environment.
import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { useLocation } from 'wouter-preact';
import { pickupBranch, type Fulfillment } from '../../shared/delivery.ts';
import type { Order, SaleUnit } from '../../shared/types.ts';
import { isPackUnit, MAX_QTY, perText, QTY_DECIMALS, UNIT_LABEL } from '../../shared/units.ts';
import { money } from './format.ts';
import { haptic, inTelegram, repaintMainButton, tg } from './tg.ts';

type MainButtonProps = { text: string; onClick: () => void; loading?: boolean; disabled?: boolean };

export function MainButton(props: MainButtonProps) {
  return inTelegram ? <NativeMainButton {...props} /> : <FallbackMainButton {...props} />;
}

/**
 * Telegram has one main button and one back button for the whole app, but each page shows its own.
 * When a page is replaced, Preact may run the leaving page's cleanup after the new page has shown its button,
 * so a plain hide() there would hide the new page's button. Only the instance that showed it last may hide it.
 */
const owner = { main: 0, back: 0 };
let instances = 0;
const useInstanceId = () => useState(() => ++instances)[0];

function NativeMainButton({ text, onClick, loading = false, disabled = false }: MainButtonProps) {
  const id = useInstanceId();
  const handler = useRef(onClick);
  handler.current = onClick;

  useEffect(() => {
    const fire = () => handler.current();
    tg.MainButton.onClick(fire);
    return () => {
      tg.MainButton.offClick(fire);
      if (owner.main === id) tg.MainButton.hide();
    };
  }, []);

  // Set right after the render (a plain useEffect waits for the next frame), then send once more shortly
  // after: some Telegram clients show a new text only when the next update arrives (see repaintMainButton).
  useLayoutEffect(() => {
    owner.main = id;
    tg.MainButton.setParams({ text, is_visible: true, is_active: !disabled && !loading });
    if (loading) tg.MainButton.showProgress(false);
    else tg.MainButton.hideProgress();
    const repaint = setTimeout(repaintMainButton, 150);
    return () => clearTimeout(repaint);
  }, [text, loading, disabled]);

  return null;
}

function FallbackMainButton({ text, onClick, loading, disabled }: MainButtonProps) {
  return (
    <div class="main-button-bar">
      <button class="main-button" onClick={onClick} disabled={disabled || loading}>
        {loading ? <span class="spinner" /> : text}
      </button>
    </div>
  );
}

/** Telegram back button that goes to a fixed parent screen, so deep links always have a sensible way back. */
export function BackButton({ to }: { to: string }) {
  const [, navigate] = useLocation();
  const id = useInstanceId();
  const target = useRef(to);
  target.current = to;

  useLayoutEffect(() => {
    if (!inTelegram) return;
    owner.back = id;
    const back = () => navigate(target.current);
    tg.BackButton.onClick(back);
    tg.BackButton.show();
    return () => {
      tg.BackButton.offClick(back);
      if (owner.back === id) tg.BackButton.hide();
    };
  }, []);

  if (inTelegram) return null;
  return (
    <button class="icon-button back-fallback" onClick={() => navigate(to)} aria-label="Orqaga">
      <Icon name="back" />
    </button>
  );
}

/** What the field shows for a quantity: "1,5" (decimal comma), or empty for none. */
const qtyValue = (qty: number) => (qty ? String(qty).replace('.', ',') : '');

/**
 * Keeps what was typed to a valid quantity for the unit: digits, plus for kg one decimal separator
 * (comma or point, shown as a comma) and at most QTY_DECIMALS digits after it. "1," stays while typing.
 */
function cleanQty(typed: string, unit: SaleUnit): string {
  const decimals = QTY_DECIMALS[unit];
  const [whole, ...rest] = typed.replace(/\./g, ',').replace(/[^\d,]/g, '').split(',');
  let s = whole.replace(/^0+(?=\d)/, '');
  if (decimals && rest.length) s = `${s || '0'},${rest.join('').slice(0, decimals)}`;
  return Number(s.replace(',', '.')) > MAX_QTY ? String(MAX_QTY) : s;
}

/**
 * Quantity control. Not in the cart: one "Savatga" button that adds the first unit. In the cart: a stepper,
 * [- 12 dona +], whose number is a field, so large amounts are typed (tapping it selects the number).
 * The cart follows the number as it is typed. Minus at the smallest amount shows a bin and removes the item;
 * an emptied field removes it when the field loses focus, so a cart row doesn't vanish mid-typing.
 */
export function QtyInput({ qty, unit, onChange }: { qty: number; unit: SaleUnit; onChange: (qty: number) => void }) {
  const [value, setValue] = useState(qtyValue(qty));
  const focused = useRef(false);

  // Follow cart changes made elsewhere (e.g. the same product's field on another screen), but not mid-typing.
  useEffect(() => {
    if (!focused.current) setValue(qtyValue(qty));
  }, [qty]);

  const number = (s: string) => Number(s.replace(',', '.'));
  const step = QTY_DECIMALS[unit] ? 0.5 : 1; // half a kilo, one piece or pack

  function set(next: number) {
    const n = Math.min(MAX_QTY, Math.max(0, Math.round(next * 10) / 10));
    setValue(qtyValue(n));
    onChange(n);
    haptic.tap();
  }

  if (!qty && !focused.current)
    return (
      <button type="button" class="qty-add" onClick={() => set(1)}>
        <Icon name="plus" />
        Savatga
      </button>
    );

  const last = qty <= step; // one more minus removes it
  return (
    <form
      class="qty"
      onSubmit={(e) => {
        e.preventDefault();
        (e.currentTarget.querySelector('input') as HTMLInputElement).blur(); // Enter closes the keyboard
      }}
    >
      <button type="button" class="qty-step" aria-label={last ? 'Olib tashlash' : 'Kamaytirish'} onClick={() => set(qty - step)}>
        <Icon name={last ? 'trash' : 'minus'} />
      </button>
      <label class="qty-value">
        <input
          inputMode={QTY_DECIMALS[unit] ? 'decimal' : 'numeric'}
          enterKeyHint="done"
          placeholder="0"
          aria-label="Miqdor"
          value={value}
          style={{ width: `${Math.max(1, value.length) + 0.5}ch` }} // as wide as its number, so "12 dona" sits centered
          onFocus={(e) => {
            focused.current = true;
            e.currentTarget.select(); // typing replaces the number
          }}
          onBlur={() => {
            focused.current = false;
            if (!number(value)) {
              setValue('');
              onChange(0);
            } else setValue(qtyValue(number(value))); // "1," becomes "1"
          }}
          onInput={(e) => {
            const next = cleanQty(e.currentTarget.value, unit);
            e.currentTarget.value = next; // keep the field in sync even when the state value doesn't change
            setValue(next);
            if (number(next) > 0) onChange(number(next));
          }}
        />
        <span>{UNIT_LABEL[unit]}</span>
      </label>
      <button type="button" class="qty-step" aria-label="Ko'paytirish" onClick={() => set(qty + step)}>
        <Icon name="plus" />
      </button>
    </form>
  );
}

/**
 * Price of one unit, e.g. "1 600 so'm / dona", "85 000 so'm / kg", "70 000 so'm / 10 talik pachka".
 * The unit is dimmed so the number stays prominent. Discounted, the price paid comes first in the sale color,
 * then the regular price crossed out, as on the big marketplaces.
 * `stacked` (product cards): the price on its own line and what it buys under it ("1 dona", "10 talik pachka"),
 * so a long unit never wraps the price.
 */
export function UnitPrice({ value, oldPrice, unit, packSize, stacked }: { value: number; oldPrice?: number | null; unit: SaleUnit; packSize?: number; stacked?: boolean }) {
  const old = oldPrice ? <s class="old-price">{money(oldPrice).replace(" so'm", '')}</s> : null;
  const price = <span class={oldPrice ? 'sale-price' : undefined}>{money(value)}</span>;
  if (stacked)
    return (
      <span class="unit-price stacked">
        <span class="price-line">
          {price} {old}
        </span>
        <span class="unit">{isPackUnit(unit) ? perText(unit, packSize) : `1 ${UNIT_LABEL[unit]}`}</span>
      </span>
    );
  return (
    <span class="unit-price">
      {price}
      <span class="unit"> / {perText(unit, packSize)}</span> {old}
    </span>
  );
}

/** "−17%" over a product photo. */
export const DiscountBadge = ({ percent }: { percent: number }) => (percent > 0 ? <span class="discount-badge">−{percent}%</span> : null);

/** Pickup at a branch, delivery, or anything else (agreed by phone). */
export const fulfillmentIcon = (f: Fulfillment): IconName => (pickupBranch(f) ? 'store' : f === 'other' ? 'help' : 'truck');

/** Payment status always; completion only once done (not completed is the normal state, so it adds no badge). */
export function StatusBadges({ order }: { order: Pick<Order, 'paidAt' | 'completedAt'> }) {
  return (
    <span class="badges">
      <span class={`badge ${order.paidAt ? 'badge-paid' : 'badge-unpaid'}`}>{order.paidAt ? "To'langan" : "To'lanmagan"}</span>
      {order.completedAt && <span class="badge badge-completed">Bajarildi</span>}
    </span>
  );
}

/** Loading/error/empty states for a page body. */
export function Status({ error, children }: { error?: string; children?: ComponentChildren }) {
  if (error) return <div class="status">{error}</div>;
  if (children) return <div class="status">{children}</div>;
  return (
    <div class="status">
      <span class="spinner" />
    </div>
  );
}

const paths = {
  box: 'M3 7.5L12 3l9 4.5v9L12 21l-9-4.5zM3 7.5L12 12l9-4.5M12 12v9',
  back: 'M15 18l-6-6 6-6',
  receipt: 'M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6',
  settings: 'M4 6h16M4 12h16M4 18h16M8 4v4M16 10v4M10 16v4',
  image: 'M4 5h16v14H4zM4 15l4-4 4 4 3-3 5 5M15 9h.01',
  chevron: 'M9 6l6 6-6 6',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  close: 'M7 7l10 10M17 7L7 17',
  trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3',
  search: 'M11 4a7 7 0 1 0 0 14a7 7 0 1 0 0-14zM20 20l-4-4',
  store: 'M3 8l2-4h14l2 4zM21 8v1.5a3 3 0 0 1-6 0a3 3 0 0 1-6 0a3 3 0 0 1-6 0V8M5 12.5V20h14v-7.5M10 20v-4.5h4V20',
  truck: 'M14 17V6H2v11h3M9 17h6M14 9h4l4 4.5V17h-3M17 15a2 2 0 1 0 0 4a2 2 0 1 0 0-4zM7 15a2 2 0 1 0 0 4a2 2 0 1 0 0-4z',
  help: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18zM9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.4M12 17h.01',
  user: 'M12 4a4 4 0 1 0 0 8a4 4 0 1 0 0-8zM4 20a8 8 0 0 1 16 0',
  phone: 'M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2',
  pin: 'M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21zM12 7a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5z',
};

type IconName = keyof typeof paths;

export function Icon({ name }: { name: IconName }) {
  return (
    <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <path d={paths[name]} />
    </svg>
  );
}
