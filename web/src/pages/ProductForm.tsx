import { useEffect, useRef, useState } from 'preact/hooks';
import { useLocation } from 'wouter-preact';
import type { PackUnit, Product, Unit } from '../../../shared/types.ts';
import { capitalLabel, PACK_UNITS, PRODUCT_UNITS, UNIT_LABEL } from '../../../shared/units.ts';
import { api, useApi } from '../api.ts';
import { centerSquare, ImageCrop } from '../crop.tsx';
import { alert, confirm, haptic } from '../tg.ts';
import { BackButton, Icon, MainButton, Status } from '../ui.tsx';

const MAX_PHOTOS = 10; // same limit as the server

/**
 * A photo in the form. `src` is what is shown: the product's URL, a picked file, or the cropped result.
 * `edited`: picked or moved/zoomed since it was last cropped; cropping turns it into `upload`.
 */
type Photo = { src: string; upload: Blob | null; edited: boolean };

/** Create (id = null) or edit a product. The first photo is the cover in the catalog. */
export function ProductForm({ id }: { id: number | null }) {
  const [, navigate] = useLocation();
  const products = useApi<Product[]>('/products');
  const existing = id === null ? null : products.data?.find((p) => p.id === id);

  const [name, setName] = useState('');
  const [price, setPrice] = useState('');
  const [unit, setUnit] = useState<Unit>('piece');
  const [packSize, setPackSize] = useState('');
  const [packPrice, setPackPrice] = useState('');
  const [discountPrice, setDiscountPrice] = useState(''); // empty: no discount
  const [packDiscountPrice, setPackDiscountPrice] = useState('');
  const [packUnit, setPackUnit] = useState<PackUnit>('pack');
  // Ways customers can buy it. A switched-off way keeps its fields, and the server keeps them for later.
  const [sellUnit, setSellUnit] = useState(true);
  const [sellPack, setSellPack] = useState(false);
  const [description, setDescription] = useState('');
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [selected, setSelected] = useState(0);
  const crop = useRef<(() => Promise<Blob>) | null>(null);
  const [invalid, setInvalid] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!existing) return;
    setName(existing.name);
    setPrice(existing.price === null ? '' : String(existing.price));
    setDiscountPrice(existing.discountPrice === null ? '' : String(existing.discountPrice));
    setPackDiscountPrice(existing.pack?.discountPrice ? String(existing.pack.discountPrice) : '');
    setUnit(existing.unit);
    setPackSize(existing.pack ? String(existing.pack.size) : '');
    setPackPrice(existing.pack ? String(existing.pack.price) : '');
    setPackUnit(existing.pack?.unit ?? 'pack');
    setSellUnit(existing.onSale.unit);
    setSellPack(existing.onSale.pack);
    setDescription(existing.description);
    setPhotos(existing.images.map((src) => ({ src, upload: null, edited: false })));
  }, [existing?.id]);

  const markValid = (key: string) => setInvalid((s) => new Set([...s].filter((k) => k !== key)));

  /** onInput for a whole-number field. */
  const digits = (set: (v: string) => void, key: string) => (e: Event) => {
    set((e.currentTarget as HTMLInputElement).value.replace(/\D/g, ''));
    markValid(key);
  };

  /** Crops photo `i` if it changed: the selected one as framed, any other one centered. */
  async function cropPhoto(list: Photo[], i: number): Promise<Photo[]> {
    const p = list[i];
    if (!p?.edited) return list;
    const blob = i === selected && crop.current ? await crop.current() : await centerSquare(p.src);
    if (p.src.startsWith('blob:')) URL.revokeObjectURL(p.src);
    return list.map((q, j) => (j === i ? { src: URL.createObjectURL(blob), upload: blob, edited: false } : q));
  }

  /** Only the selected photo has a frame, so its crop is applied before another one takes its place. */
  async function select(i: number, list = photos) {
    try {
      const next = await cropPhoto(list, selected);
      setPhotos(next);
      setSelected(i);
    } catch (e) {
      alert((e as Error).message);
    }
  }

  function pick(input: HTMLInputElement) {
    const files = [...(input.files ?? [])].slice(0, MAX_PHOTOS - photos.length);
    input.value = ''; // picking the same file again still fires change
    if (!files.length) return;
    const added = files.map((f) => ({ src: URL.createObjectURL(f), upload: null, edited: true }));
    markValid('image');
    if (!photos.length) {
      setPhotos(added);
      setSelected(0);
    } else select(photos.length, [...photos, ...added]);
  }

  function edit() {
    setPhotos((list) => (list[selected].edited ? list : list.map((p, j) => (j === selected ? { ...p, edited: true } : p))));
  }

  function remove() {
    const p = photos[selected];
    if (p.src.startsWith('blob:')) URL.revokeObjectURL(p.src);
    setPhotos(photos.filter((_, j) => j !== selected));
    setSelected(Math.max(0, Math.min(selected, photos.length - 2)));
  }

  /** Moves the selected photo one place left (-1) or right (+1). */
  function move(step: -1 | 1) {
    const to = selected + step;
    const next = [...photos];
    [next[selected], next[to]] = [next[to], next[selected]];
    setPhotos(next);
    setSelected(to);
    haptic.tap();
  }

  // A kg product is always sold per kg and has no pack.
  const piece = unit === 'piece';
  const sellsUnit = !piece || sellUnit;
  const sellsPack = piece && sellPack;

  /** A way to buy: its switch, then its fields while it is on. */
  const saleOption = (label: string, on: boolean, set: ((on: boolean) => void) | null, fields: preact.ComponentChildren) => (
    <section class={`card fields sale-option ${on ? '' : 'off'} ${invalid.has('sale') ? 'invalid' : ''}`}>
      <label class="sale-option-head switch-row">
        <span class="row-main">{label}</span>
        <input
          type="checkbox"
          role="switch"
          class="switch"
          aria-label={label}
          checked={on}
          disabled={!set}
          onChange={(e) => {
            set?.(e.currentTarget.checked);
            markValid('sale');
            haptic.tap();
          }}
        />
      </label>
      {on && fields}
    </section>
  );

  /** Optional discounted price under a regular one: customers pay it and see the regular price crossed out. */
  const discountField = (value: string, set: (v: string) => void, key: string) => (
    <label class={`suffix-field ${invalid.has(key) ? 'invalid' : ''}`}>
      <input placeholder="Chegirmali narxi" inputMode="numeric" value={value} onInput={digits(set, key)} />
      <span class="muted">so'm</span>
    </label>
  );

  async function save() {
    const bad = new Set<string>();
    if (!photos.length) bad.add('image');
    if (!name.trim()) bad.add('name');
    if (!sellsUnit && !sellsPack) bad.add('sale');
    if (sellsUnit && !(Number(price) > 0)) bad.add('price');
    if (sellsPack && !(Number(packSize) >= 2)) bad.add('packSize');
    if (sellsPack && !(Number(packPrice) > 0)) bad.add('packPrice');
    // A discounted price must be below the regular one (the server says the same for a way that is off).
    if (discountPrice && !(Number(discountPrice) < Number(price))) bad.add('discountPrice');
    if (packDiscountPrice && !(Number(packDiscountPrice) < Number(packPrice))) bad.add('packDiscountPrice');
    if (bad.size) {
      haptic.error();
      setInvalid(bad);
      return;
    }

    setSaving(true);
    try {
      let list = photos;
      for (let i = 0; i < list.length; i++) list = await cropPhoto(list, i);
      setPhotos(list); // a retry after an error doesn't crop again

      const form = new FormData();
      form.set('name', name.trim());
      form.set('price', price);
      form.set('unit', unit);
      form.set('packSize', packSize);
      form.set('packPrice', packPrice);
      form.set('discountPrice', discountPrice);
      form.set('packDiscountPrice', packDiscountPrice);
      form.set('packUnit', packUnit);
      form.set('sellUnit', sellsUnit ? '1' : '0');
      form.set('sellPack', sellsPack ? '1' : '0');
      form.set('description', description.trim());
      for (const p of list) form.append('images', p.upload ? new File([p.upload], 'image.jpg', { type: 'image/jpeg' }) : p.src);

      const saved = await api<Product>(id === null ? '/products' : `/products/${id}`, { method: id === null ? 'POST' : 'PUT', form });
      // Show the saved product right away; the list refetches in the background.
      const all = products.data ?? [];
      products.mutate(id === null ? [...all, saved] : all.map((p) => (p.id === id ? saved : p)));
      haptic.success();
      navigate('/admin/products', { replace: true });
    } catch (e) {
      alert((e as Error).message);
      setSaving(false);
    }
  }

  async function deleteProduct() {
    if (!(await confirm(`"${name}" o'chirilsinmi?`))) return;
    try {
      await api(`/products/${id}`, { method: 'DELETE' });
      navigate('/admin/products', { replace: true });
    } catch (e) {
      alert((e as Error).message);
    }
  }

  if (id !== null && !existing) return <Status error={products.error ?? (products.data ? 'Mahsulot topilmadi' : undefined)} />;

  const current = photos[selected];

  return (
    <div class="page">
      <BackButton to="/admin/products" />

      <ImageCrop
        src={current?.src}
        invalid={invalid.has('image')}
        cropRef={crop}
        onPick={() => fileInput.current?.click()}
        onEdit={edit}
        onError={() => {
          remove();
          alert("Rasmni ochib bo'lmadi. Boshqa rasm tanlang");
        }}
      >
        <button class="icon-button photo-action photo-remove" onClick={remove} aria-label="Rasmni olib tashlash">
          <Icon name="trash" />
        </button>
        {selected > 0 && (
          <button class="icon-button photo-action photo-left" onClick={() => move(-1)} aria-label="Chapga">
            <Icon name="back" />
          </button>
        )}
        {selected < photos.length - 1 && (
          <button class="icon-button photo-action photo-right" onClick={() => move(1)} aria-label="O'ngga">
            <Icon name="chevron" />
          </button>
        )}
      </ImageCrop>
      <input ref={fileInput} type="file" accept="image/*" multiple hidden onChange={(e) => pick(e.currentTarget)} />

      {photos.length > 0 && (
        <div class="photo-strip">
          {photos.map((p, i) => (
            <button key={p.src} class={`photo-thumb ${i === selected ? 'selected' : ''}`} onClick={() => i !== selected && select(i)}>
              <img src={p.src} alt="" />
            </button>
          ))}
          {photos.length < MAX_PHOTOS && (
            <button class="photo-thumb photo-add" onClick={() => fileInput.current?.click()} aria-label="Rasm qo'shish">
              <Icon name="plus" />
            </button>
          )}
        </div>
      )}

      <section class="card fields">
        <input
          class={invalid.has('name') ? 'invalid' : ''}
          placeholder="Nomi"
          value={name}
          onInput={(e) => {
            setName(e.currentTarget.value);
            markValid('name');
          }}
        />
      </section>

      {saleOption(
        piece ? 'Donalab' : 'Kilolab',
        sellsUnit,
        piece ? setSellUnit : null,
        <>
          <label class={`suffix-field ${invalid.has('price') ? 'invalid' : ''}`}>
            <input
              placeholder="Narxi"
              inputMode="numeric"
              value={price}
              onInput={digits(setPrice, 'price')}
            />
            <span class="muted">so'm /</span>
            <span class="unit-switch" role="radiogroup">
              {PRODUCT_UNITS.map((u) => (
                <button
                  key={u}
                  type="button"
                  role="radio"
                  aria-checked={u === unit}
                  class={u === unit ? 'active' : ''}
                  onClick={() => {
                    setUnit(u);
                    haptic.tap();
                  }}
                >
                  {UNIT_LABEL[u]}
                </button>
              ))}
            </span>
          </label>
          {discountField(discountPrice, setDiscountPrice, 'discountPrice')}
        </>,
      )}

      {piece &&
        saleOption(
          `${capitalLabel(packUnit)}lab`,
          sellsPack,
          setSellPack,
          <>
            <label class={`suffix-field ${invalid.has('packSize') ? 'invalid' : ''}`}>
              <input placeholder={`${capitalLabel(packUnit)}da`} inputMode="numeric" value={packSize} onInput={digits(setPackSize, 'packSize')} />
              <span class="muted">ta</span>
            </label>
            <label class={`suffix-field ${invalid.has('packPrice') ? 'invalid' : ''}`}>
              <input placeholder={`${capitalLabel(packUnit)} narxi`} inputMode="numeric" value={packPrice} onInput={digits(setPackPrice, 'packPrice')} />
              <span class="muted">so'm /</span>
              <span class="unit-switch" role="radiogroup">
                {PACK_UNITS.map((u) => (
                  <button
                    key={u}
                    type="button"
                    role="radio"
                    aria-checked={u === packUnit}
                    class={u === packUnit ? 'active' : ''}
                    onClick={() => {
                      setPackUnit(u);
                      haptic.tap();
                    }}
                  >
                    {UNIT_LABEL[u]}
                  </button>
                ))}
              </span>
            </label>
            {discountField(packDiscountPrice, setPackDiscountPrice, 'packDiscountPrice')}
          </>,
        )}

      <section class="card fields">
        <AutoTextarea placeholder="Tavsif" maxLength={2000} value={description} onInput={setDescription} />
      </section>

      {id !== null && (
        <button class="text-button danger" onClick={deleteProduct}>
          O'chirish
        </button>
      )}

      <MainButton text="Saqlash" onClick={save} loading={saving} />
    </div>
  );
}

/** A textarea that grows with its text instead of scrolling inside. */
function AutoTextarea(props: { placeholder: string; maxLength: number; value: string; onInput: (v: string) => void }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current!;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [props.value]);
  return (
    <textarea
      ref={ref}
      rows={3}
      placeholder={props.placeholder}
      maxLength={props.maxLength}
      value={props.value}
      onInput={(e) => props.onInput(e.currentTarget.value)}
    />
  );
}
