import type { MarketingLocale } from '@utils/locale';
import { en } from './en';

/**
 * Copy module: satu tabel copy Bahasa Indonesia (kunci `en` dipertahankan
 * dari struktur upstream ScrewFast; locale fr dibuang).
 */
export type Copy = typeof en;

const tables: Record<MarketingLocale, Copy> = { en };

export function getCopy(locale: MarketingLocale): Copy {
  return tables[locale];
}
