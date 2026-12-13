import { SUPPORTED_LOCALES } from '../../locales/languages.js';
import { selectContentLanguage } from './language-selection.js';
import { isUuid } from './uuid.js';

const LOCALE_BY_LOWERCASE = new Map<string, string>(
  SUPPORTED_LOCALES.map(code => [code.toLowerCase(), code])
);

/** The supported locale written as `value` in any letter case, in its canonical case. */
export const canonicalLocaleCode = (value: string | undefined): string | null =>
  value ? (LOCALE_BY_LOWERCASE.get(value.toLowerCase()) ?? null) : null;

/** The supported languages a multilingual value has text in, in the order of SUPPORTED_LOCALES. */
export const languagesWithText = (...values: Array<Record<string, string> | null | undefined>): string[] => {
  const available = new Set<string>();
  for (const value of values) {
    if (!value) continue;
    for (const [lang, text] of Object.entries(value)) {
      if (typeof text === 'string' && text.trim().length > 0) available.add(lang);
    }
  }
  return SUPPORTED_LOCALES.filter(lang => available.has(lang));
};

/** A first address segment that names a language, which no page may use. */
export const isLanguagePrefixSegment = (segment: string | undefined) => canonicalLocaleCode(segment) !== null;

export interface LanguagePrefixMatch {
  lang: string;
  // The address without the language segment, starting with "/".
  rest: string;
  // The segment as written, which may differ from `lang` in letter case.
  written: string;
}

/**
 * Splits `/de/moonshot-ai` into the language and the rest. A language segment
 * alone is not a prefix, and `/id/<uuid>` stays the permanent link route
 * although "id" is also the code for Indonesian.
 */
export const parseLanguagePrefix = (pathname: string): LanguagePrefixMatch | null => {
  const match = /^\/([^/]+)(\/.+)$/.exec(pathname);
  if (!match) return null;
  const [, written, rest] = match;
  const lang = canonicalLocaleCode(written);
  if (!lang) return null;
  if (lang === 'id' && isUuid(rest.slice(1))) return null;
  return { lang, rest, written };
};

/**
 * The address of a page in one language: the plain address for the page's
 * canonical language, the language code in front for the others.
 */
export const languageAddress = (plainPath: string, lang: string | null | undefined, canonicalLang: string) =>
  !lang || lang === canonicalLang ? plainPath : `/${lang}${plainPath}`;

/** The address of a page in one language, always with the language in front. */
export const explicitLanguageAddress = (plainPath: string, lang: string) => `/${lang}${plainPath}`;

/**
 * The language a page's plain address shows: its canonical language when the
 * page has text in it, otherwise English, otherwise its first language.
 */
export const plainAddressLanguage = (canonicalLanguage: string | null | undefined, availableLangs: string[]) =>
  selectContentLanguage({ canonicalLanguage, availableLanguages: availableLangs }) ?? canonicalLanguage ?? 'en';

/**
 * The language to show: the one in the address when the page has it,
 * otherwise the plain address's language.
 */
export const pageDisplayLanguage = ({
  addressLang,
  plainLang,
  availableLangs,
}: {
  addressLang: string | null | undefined;
  plainLang: string;
  availableLangs: string[];
}) => (addressLang && availableLangs.includes(addressLang) ? addressLang : plainLang);

/**
 * Of the languages a reader's browser asks for, in order of preference, the
 * first one the page has, unless the page is already shown in it.
 */
export const offeredLanguage = ({
  preferred,
  shownLang,
  availableLangs,
}: {
  preferred: readonly string[];
  shownLang: string;
  availableLangs: string[];
}): string | null => {
  for (const candidate of preferred) {
    const code = canonicalLocaleCode(candidate) ?? canonicalLocaleCode(candidate.split('-')[0]);
    if (!code) continue;
    if (code === shownLang) return null;
    if (availableLangs.includes(code)) return code;
  }
  return null;
};

// Open Graph wants a language and a territory. These are the territories its
// consumers expect for each of our languages.
const OG_LOCALES: Record<string, string> = {
  ar: 'ar_AR',
  bn: 'bn_IN',
  de: 'de_DE',
  en: 'en_US',
  eo: 'eo_EO',
  es: 'es_ES',
  fi: 'fi_FI',
  fr: 'fr_FR',
  hi: 'hi_IN',
  hu: 'hu_HU',
  id: 'id_ID',
  it: 'it_IT',
  ja: 'ja_JP',
  ko: 'ko_KR',
  lt: 'lt_LT',
  mk: 'mk_MK',
  nl: 'nl_NL',
  pl: 'pl_PL',
  pt: 'pt_BR',
  'pt-PT': 'pt_PT',
  ru: 'ru_RU',
  sk: 'sk_SK',
  sl: 'sl_SI',
  sv: 'sv_SE',
  tr: 'tr_TR',
  uk: 'uk_UA',
  ur: 'ur_PK',
  zh: 'zh_CN',
  'zh-Hant': 'zh_TW',
};

export const openGraphLocale = (lang: string) => OG_LOCALES[lang] ?? lang.replace('-', '_');
