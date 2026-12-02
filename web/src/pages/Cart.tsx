import { useEffect, useState } from 'preact/hooks';
import { useLocation } from 'wouter-preact';
import { FULFILLMENTS, isOffered, OFFERED_FULFILLMENTS, pickupBranch, type Fulfillment } from '../../../shared/delivery.ts';
import type { Contact, LatLng, Me, Order, Product } from '../../../shared/types.ts';
import { api, prime, useApi } from '../api.ts';
import { cartLines, clearCart, draft, linesTotal, regularTotal, setQty } from '../cart.ts';
import { lineTotal } from '../../../shared/units.ts';
import { money } from '../format.ts';
import { LocationPreview } from '../map.tsx';
import { alert, allowBotMessages, confirm, haptic, inTelegram, tg } from '../tg.ts';
import { BackButton, Icon, MainButton, QtyInput, Status, UnitPrice } from '../ui.tsx';

type Field = keyof Contact | 'location';

/** The first choice at checkout; the place (a branch, a delivery area) comes second. */
type Mode = 'pickup' | 'delivery';
const MODES: Mode[] = ['pickup', 'delivery'];
const MODE_TEXT: Record<Mode, string> = { pickup: 'Olib ketish', delivery: 'Yetkazib berish' };
const modeOf = (f: Fulfillment): Mode => (pickupBranch(f) ? 'pickup' : 'delivery');

/** Checkout fields that are missing or wrong, in screen order. `location`: the one sent in the bot chat. */
function invalidFields(c: Contact, location: LatLng | null | undefined): Field[] {
  const bad: Field[] = [];
  if (!c.name.trim()) bad.push('name');
  if (c.phone.replace(/\D/g, '').length < 9) bad.push('phone');
  if (!isOffered(c.fulfillment)) bad.push('fulfillment'); // a hidden option kept from a draft or the last order counts as not chosen
  else if (!pickupBranch(c.fulfillment) && !location) bad.push('location');
  return bad;
}

/** "+998 90 123 45 67" while typing an Uzbek number; any other number is kept as typed. */
function formatPhone(typed: string): string {
  const digits = typed.replace(/\D/g, '');
  if (!digits.startsWith('998')) return typed;
  const groups = [3, 2, 3, 2, 2];
  let rest = digits.slice(0, 12);
  const parts: string[] = [];
  for (const n of groups) {
    if (!rest) break;
    parts.push(rest.slice(0, n));
    rest = rest.slice(n);
  }
  return `+${parts.join(' ')}`;
}

export function Cart() {
  const [, navigate] = useLocation();
  const products = useApi<Product[]>('/products');
  const me = useApi<Me>('/me');
  const [invalid, setInvalid] = useState<Partial<Record<Field, boolean>>>({});
  const [sending, setSending] = useState(false);
  const [requesting, setRequesting] = useState(false);
  const [pendingMode, setPendingMode] = useState<Mode | null>(null); // picked, its place not yet

  const lines = cartLines(products.data ?? []);
  const total = linesTotal(lines);
  const saved = regularTotal(lines) - total;
  const form = draft.value;

  // Prefill from the last order, or from the Telegram profile on the first order.
  useEffect(() => {
    if (!me.data || form.name || form.phone || form.fulfillment) return;
    const u = tg.initDataUnsafe.user;
    draft.value = me.data.contact ?? { name: [u?.first_name, u?.last_name].filter(Boolean).join(' '), phone: '', fulfillment: null };
  }, [me.data]);

  // Back from the bot chat with the app still open: pick up the location just sent.
  useEffect(() => {
    const refresh = () => document.visibilityState === 'visible' && me.reload();
    document.addEventListener('visibilitychange', refresh);
    tg.onEvent('activated', me.reload);
    return () => {
      document.removeEventListener('visibilitychange', refresh);
      tg.offEvent('activated', me.reload);
    };
  }, [me.reload]);

  // Emptied the cart from here: nothing left to check out.
  useEffect(() => {
    if (products.data && lines.length === 0 && !sending) navigate('/');
  }, [products.data, lines.length]);

  const update = <K extends keyof Contact>(key: K, value: Contact[K]) => {
    draft.value = { ...draft.value, [key]: value };
    setInvalid((s) => ({ ...s, [key]: false }));
  };

  /** Pickup or delivery. With a single place to choose from (one branch), that place is chosen right away. */
  function pickMode(mode: Mode) {
    haptic.tap();
    const current = isOffered(form.fulfillment) ? form.fulfillment : null;
    if (current && modeOf(current) === mode) return;
    const places = OFFERED_FULFILLMENTS.filter((f) => modeOf(f) === mode);
    setPendingMode(mode);
    update('fulfillment', places.length === 1 ? places[0] : null);
  }

  async function clear() {
    if (await confirm('Savat tozalansinmi?')) clearCart();
  }

  /** The bot asks for the location in the chat, and the app takes the user there. Its reply has a button back here. */
  async function sendLocation() {
    haptic.tap();
    setRequesting(true);
    await allowBotMessages(); // the request is a bot message
    try {
      const { chat } = await api<{ chat: string | null }>('/location/request', { method: 'POST' });
      setInvalid((s) => ({ ...s, location: false }));
      if (inTelegram && chat) {
        tg.openTelegramLink(chat);
        tg.close(); // newer clients keep the app open after openTelegramLink; the bot's button reopens it on the cart
      }
    } catch (e) {
      haptic.error();
      alert((e as Error).message);
    }
    setRequesting(false);
  }

  async function submit() {
    const bad = invalidFields(form, me.data?.location);
    if (bad.length) {
      haptic.error();
      setInvalid(Object.fromEntries(bad.map((k) => [k, true])));
      if (bad[0] === 'fulfillment' || bad[0] === 'location') document.getElementById(bad[0])?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      else document.querySelector<HTMLElement>(`[name=${bad[0]}]`)?.focus();
      return;
    }
    setSending(true);
    await allowBotMessages(); // so the bot can send the order confirmation to the customer's chat
    try {
      const order = await api<Order>('/orders', {
        method: 'POST',
        json: { ...form, items: lines.map((l) => ({ productId: l.product.id, qty: l.qty, pack: l.pack })) },
      });
      haptic.success();
      prime(`/orders/${order.id}`, order);
      clearCart();
      navigate(`/orders/${order.id}`, { replace: true });
    } catch (e) {
      haptic.error();
      alert((e as Error).message);
      products.reload();
      setSending(false);
    }
  }

  if (!products.data) return <Status error={products.error} />;

  const chosen = isOffered(form.fulfillment) ? form.fulfillment : null;
  const branch = chosen && pickupBranch(chosen);
  const location = me.data?.location;
  const mode = chosen ? modeOf(chosen) : pendingMode;
  const places = OFFERED_FULFILLMENTS.filter((f) => modeOf(f) === mode);

  return (
    <div class="page">
      <BackButton to="/" />

      <header class="page-head">
        <h1>Savat</h1>
        <span class="muted">{lines.length} ta mahsulot</span>
        <button class="text-link" onClick={clear}>
          Tozalash
        </button>
      </header>

      <section class="card list">
        {lines.map((l) => (
          <div class="row cart-line" key={l.key}>
            <img class="thumb" src={l.product.images[0]} alt="" />
            <div class="row-main">
              <div class="cart-line-head">
                <div class="cart-line-name">{l.product.name}</div>
                <button class="cart-line-remove" aria-label="Olib tashlash" onClick={() => (setQty(l.key, 0), haptic.tap())}>
                  <Icon name="trash" />
                </button>
              </div>
              <div class="muted">
                <UnitPrice value={l.price} oldPrice={l.oldPrice} unit={l.unit} packSize={l.product.pack?.size} />
              </div>
              <div class="cart-line-foot">
                <QtyInput qty={l.qty} unit={l.unit} onChange={(n) => setQty(l.key, n)} />
                <b>{money(lineTotal(l.price, l.qty))}</b>
              </div>
            </div>
          </div>
        ))}
      </section>

      <h2 class="section-title">Qabul qiluvchi</h2>
      <section class="card fields">
        <label class={`suffix-field icon-field ${invalid.name ? 'invalid' : ''}`}>
          <Icon name="user" />
          <input name="name" placeholder="Ism" autocomplete="name" value={form.name} onInput={(e) => update('name', e.currentTarget.value)} />
        </label>
        <label class={`suffix-field icon-field ${invalid.phone ? 'invalid' : ''}`}>
          <Icon name="phone" />
          <input
            name="phone"
            placeholder="Telefon"
            type="tel"
            autocomplete="tel"
            value={form.phone}
            onInput={(e) => update('phone', formatPhone(e.currentTarget.value))}
            onFocus={() => !draft.value.phone && update('phone', '+998 ')}
          />
        </label>
      </section>

      <h2 class="section-title">Olish usuli</h2>
      <div class="fulfillment" id="fulfillment">
        <div class={`modes ${invalid.fulfillment && !mode ? 'invalid' : ''}`} role="radiogroup">
          {MODES.map((m) => (
            <button type="button" role="radio" aria-checked={mode === m} class={`mode ${mode === m ? 'selected' : ''}`} key={m} onClick={() => pickMode(m)}>
              <Icon name={m === 'pickup' ? 'store' : 'truck'} />
              {MODE_TEXT[m]}
            </button>
          ))}
        </div>

        {places.length > 1 && (
          <section class={`card list choices ${invalid.fulfillment ? 'invalid' : ''}`} role="radiogroup">
            {places.map((f) => (
              <label class="row choice" key={f}>
                <input
                  type="radio"
                  class="radio"
                  name="fulfillment"
                  checked={chosen === f}
                  onChange={() => {
                    update('fulfillment', f);
                    haptic.tap();
                  }}
                />
                <div class="row-main">
                  <div>{FULFILLMENTS[f].area}</div>
                  {FULFILLMENTS[f].note && <div class="muted">{FULFILLMENTS[f].note}</div>}
                </div>
              </label>
            ))}
          </section>
        )}
      </div>

      {branch && (
        <section class="card place">
          <LocationPreview value={branch.location} />
          <div class="row">
            <Icon name="pin" />
            <div class="row-main">{branch.name} filiali</div>
          </div>
        </section>
      )}

      {chosen && !branch && (
        <section class={`card place ${invalid.location ? 'invalid' : ''}`} id="location">
          {location && <LocationPreview value={location} />}
          <button class="row link" onClick={sendLocation} disabled={requesting}>
            <Icon name="pin" />
            <div class="row-main">{location ? "Joylashuvni o'zgartirish" : 'Joylashuvni yuborish'}</div>
            {requesting ? <span class="spinner" /> : <Icon name="chevron" />}
          </button>
        </section>
      )}

      <section class="card summary">
        {saved > 0 && (
          <>
            <div class="summary-row">
              <span>Mahsulotlar</span>
              <span>{money(total + saved)}</span>
            </div>
            <div class="summary-row">
              <span>Chegirma</span>
              <span class="sale-price">−{money(saved)}</span>
            </div>
          </>
        )}
        <div class="summary-row summary-total">
          <span>Jami</span>
          <span>{money(total)}</span>
        </div>
      </section>

      <MainButton text={`Buyurtma berish · ${money(total)}`} onClick={submit} loading={sending} />
    </div>
  );
}
