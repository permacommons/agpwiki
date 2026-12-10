import languages from '../../../locales/languages.js';
import { languagesWithText } from '../../lib/language-paths.js';
import { escapeHtml, type LanguageOption } from '../../render.js';

type QueryParams = Record<string, string>;

type ContentLanguageArgs = {
  uiLocale: string;
  override?: string;
  availableLangs: string[];
};

export const extractQueryParams = (query: Record<string, unknown>): QueryParams => {
  const params: QueryParams = {};
  for (const [key, value] of Object.entries(query)) {
    if (typeof value === 'string' && value.length > 0) {
      params[key] = value;
    }
  }
  return params;
};

export const getAvailableLanguages = (
  ...values: Array<Record<string, string> | null | undefined>
): string[] => languagesWithText(...values);

export const normalizeOverrideLang = (override?: string): string | undefined => {
  if (typeof override !== 'string') return undefined;
  return languages.isValid(override) ? override : undefined;
};

export const resolveContentLanguage = ({
  uiLocale,
  override,
  availableLangs,
}: ContentLanguageArgs): string => {
  const has = (lang: string) => availableLangs.includes(lang);
  const normalizedOverride = normalizeOverrideLang(override);

  if (normalizedOverride && has(normalizedOverride)) {
    return normalizedOverride;
  }

  if (!normalizedOverride) {
    if (uiLocale !== 'en' && has(uiLocale)) {
      return uiLocale;
    }
    if (uiLocale === 'en' && !has('en') && availableLangs.length > 0) {
      return availableLangs[0];
    }
  }

  if (has('en')) return 'en';
  if (availableLangs.length > 0) return availableLangs[0];
  return 'en';
};

const queryOf = (params: QueryParams) => {
  const query = new URLSearchParams(params).toString();
  return query ? `?${query}` : '';
};

const buildContentLangHref = (
  path: string,
  queryParams: QueryParams,
  lang: string
): string => {
  const params = new URLSearchParams(queryParams);
  params.set('lang', lang);
  const query = params.toString();
  return query ? `${path}?${query}` : path;
};

export const renderContentLanguageRow = ({
  label,
  currentLang,
  availableLangs,
  languageOptions,
  path,
  queryParams,
  pathFor,
  fragment,
  nativeLabels = false,
}: {
  label: string;
  currentLang: string;
  availableLangs: string[];
  languageOptions: LanguageOption[];
  path: string;
  queryParams: QueryParams;
  // Each language's own address; without it, chips add ?lang= to `path`.
  pathFor?: (lang: string) => string;
  fragment?: string;
  nativeLabels?: boolean;
}): string => {
  if (!availableLangs.length) return '';

  const labels = new Map(languageOptions.map(option => [option.code, option.label]));
  const params = { ...queryParams };
  delete params.lang;

  const chips = availableLangs
    .map(lang => {
      const chipLabel = nativeLabels
        ? new Intl.DisplayNames(lang, { type: 'language', languageDisplay: 'standard' }).of(lang) ?? lang
        : labels.get(lang) ?? lang;
      const href =
        (pathFor ? `${pathFor(lang)}${queryOf(params)}` : buildContentLangHref(path, params, lang)) +
        (fragment ? `#${fragment}` : '');
      const isActive = lang === currentLang;
      const className = `content-language-chip${isActive ? ' content-language-chip--active' : ''}`;
      return `<a class="${className}" href="${escapeHtml(href)}" title="${escapeHtml(
        chipLabel
      )}" aria-current="${isActive ? 'true' : 'false'}"${nativeLabels ? ` lang="${escapeHtml(lang)}" dir="auto"` : ''}>${escapeHtml(chipLabel)}</a>`;
    })
    .join('\n');

  return `<div class="content-language-row">
  <span class="content-language-label">${escapeHtml(label)}</span>
  <div class="content-language-chips">${chips}</div>
</div>`;
};
