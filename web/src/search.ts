import { signal } from '@preact/signals';
import type { Product } from '../../shared/types.ts';

/** The catalog search, kept while visiting a product and coming back. */
export const query = signal('');

// Uzbek Cyrillic to Latin, so "бедана" finds "Bedana". Apostrophes are dropped on both sides (see fold).
const CYRILLIC: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', ғ: 'g', д: 'd', е: 'e', ё: 'yo', ж: 'j', з: 'z', и: 'i', й: 'y', к: 'k', қ: 'q',
  л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ў: 'o', ф: 'f', х: 'x', ҳ: 'h', ц: 'ts',
  ч: 'ch', ш: 'sh', щ: 'sh', ъ: '', ы: 'i', ь: '', э: 'e', ю: 'yu', я: 'ya',
};

/** Lowercase Latin without apostrophes: "Go'shti", "go‘shti", "goshti" and "гўшти" all become "goshti". */
const fold = (s: string) =>
  s
    .toLowerCase()
    .replace(/[а-яёғқўҳ]/g, (c) => CYRILLIC[c] ?? c)
    .replace(/['‘’ʻʼ`]/g, '');

/** Products whose name contains every word of the query, in any order. */
export function search(products: Product[], q: string): Product[] {
  const words = fold(q).split(/\s+/).filter(Boolean);
  if (!words.length) return products;
  return products.filter((p) => {
    const name = fold(p.name);
    return words.every((w) => name.includes(w));
  });
}
