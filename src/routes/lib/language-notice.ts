import { escapeHtml } from '../../lib/html.js';

// Stands in for the language name while the sentence is escaped, so the name
// can become a link wherever a translation puts it.
export const LANGUAGE_PLACEHOLDER = '\u0000language\u0000';

/** A language's name as written in another language: "Englisch" for English in German. */
export const languageName = (lang: string, inLanguage: string) => {
  try {
    return new Intl.DisplayNames([inLanguage], { type: 'language' }).of(lang) ?? lang;
  } catch {
    return lang;
  }
};

/** The language's name in that language, as "Deutsch" for German. */
export const nativeLanguageName = (lang: string) => languageName(lang, lang);

/**
 * "This page is also available in Deutsch", written in the offered language
 * because the reader's browser asks for it, with the name linking to it.
 */
export const renderTranslationOffer = ({ lang, href, text }: { lang: string; href: string; text: string }) => {
  const link = `<a href="${escapeHtml(href)}" hreflang="${escapeHtml(lang)}">${escapeHtml(nativeLanguageName(lang))}</a>`;
  const sentence = escapeHtml(text).split(LANGUAGE_PLACEHOLDER).join(link);
  return `<p class="language-notice" role="note" lang="${escapeHtml(lang)}" dir="auto">${sentence}</p>`;
};
