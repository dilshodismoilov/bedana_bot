// Shared UI pieces. MainButton/BackButton drive Telegram's native controls inside Telegram
// and render HTML fallbacks in a regular browser, so pages never branch on the environment.
import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { useLocation } from 'wouter-preact';
import type { Order, SaleUnit } from '../../shared/types.ts';
import { MAX_QTY, perText, QTY_DECIMALS, UNIT_LABEL } from '../../shared/units.ts';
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
 * Quantity field: the cart follows the number as it is typed, no button to press.
 * An emptied field removes the item when the field loses focus, so a cart row doesn't vanish
 * while a new number is being typed. While in the cart, an × at the start removes it in one tap.
 */
export function QtyInput({ qty, unit, onChange }: { qty: number; unit: SaleUnit; onChange: (qty: number) => void }) {
  const [value, setValue] = useState(qtyValue(qty));
  const focused = useRef(false);

  // Follow cart changes made elsewhere (e.g. the same product's field on another screen), but not mid-typing.
  useEffect(() => {
    if (!focused.current) setValue(qtyValue(qty));
  }, [qty]);

  const number = (s: string) => Number(s.replace(',', '.'));

  return (
    <form
      class={`qty ${qty ? 'in-cart' : ''}`}
      onSubmit={(e) => {
        e.preventDefault();
        (e.currentTarget.querySelector('input') as HTMLInputElement).blur(); // Enter closes the keyboard
      }}
    >
      {qty > 0 && (
        <button
          type="button"
          class="qty-remove"
          aria-label="Olib tashlash"
          onClick={() => {
            setValue('');
            onChange(0);
            haptic.tap();
          }}
        >
          <Icon name="close" />
        </button>
      )}
      <input
        inputMode={QTY_DECIMALS[unit] ? 'decimal' : 'numeric'}
        enterKeyHint="done"
        placeholder="0"
        aria-label="Miqdor"
        value={value}
        onFocus={() => (focused.current = true)}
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
    </form>
  );
}

/**
 * Price of one unit, e.g. "1 600 so'm / dona", "85 000 so'm / kg", "70 000 so'm / 10 talik pachka".
 * The unit is dimmed so the number stays prominent.
 */
export function UnitPrice({ value, unit, packSize }: { value: number; unit: SaleUnit; packSize?: number }) {
  return (
    <span class="unit-price">
      {money(value)}
      <span class="unit"> / {perText(unit, packSize)}</span>
    </span>
  );
}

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
  check: 'M5 12.5l4.5 4.5L19 7.5',
  close: 'M7 7l10 10M17 7L7 17',
  trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3',
};

export function Icon({ name }: { name: keyof typeof paths }) {
  return (
    <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <path d={paths[name]} />
    </svg>
  );
}
