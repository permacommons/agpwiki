import { z } from 'zod';

// The JSON schema says format: uuid instead of repeating zod's long pattern
// on every ID; values are still checked by the same uuid() rule.
export const uuidParam = () =>
  z.string().uuid({ message: 'Must be a valid UUID.' }).meta({ format: 'uuid', pattern: undefined });

// Same idea for timestamps: format: date-time instead of the long pattern.
export const dateTimeParam = () =>
  z.string().datetime().meta({ format: 'date-time', pattern: undefined });

// zod's int() writes the safe-integer range into the JSON schema as bounds;
// they tell a caller nothing, so only bounds given here are shown. Values
// are still checked against the safe-integer range.
export const intParam = ({ min, max }: { min?: number; max?: number } = {}) => {
  let schema = z.number().int();
  if (min !== undefined) schema = schema.min(min);
  if (max !== undefined) schema = schema.max(max);
  return schema.meta({
    ...(min === undefined && { minimum: undefined }),
    ...(max === undefined && { maximum: undefined }),
  });
};

type LocalizedMap = Record<string, string | null>;
type LocalizedMapOptional = LocalizedMap | null | undefined;
type LanguageTag = string;
type OptionalLanguageTag = LanguageTag | undefined;
type OptionalNullableLanguageTag = LanguageTag | null | undefined;

type LocalizedMapSchemaGroup = {
  required: z.ZodType<LocalizedMap>;
  optional: z.ZodType<LocalizedMapOptional>;
};

type LanguageTagSchemaGroup = {
  required: z.ZodType<LanguageTag>;
  optional: z.ZodType<OptionalLanguageTag>;
  optionalNullable: z.ZodType<OptionalNullableLanguageTag>;
};

type LocalizedSchemaOptions = {
  descriptionSuffix?: string;
  maxLength?: number;
};

type CreateLocalizedSchemasOptions = {
  languageTagMaxLength?: number;
  localized?: {
    title?: LocalizedSchemaOptions;
    body?: LocalizedSchemaOptions;
    summary?: LocalizedSchemaOptions;
    assertion?: LocalizedSchemaOptions;
    quote?: LocalizedSchemaOptions;
    locatorValue?: LocalizedSchemaOptions;
    locatorLabel?: LocalizedSchemaOptions;
    checkResults?: LocalizedSchemaOptions;
    notes?: LocalizedSchemaOptions;
    caption?: LocalizedSchemaOptions;
    altText?: LocalizedSchemaOptions;
    revSummary?: LocalizedSchemaOptions;
  };
};

export const createLocalizedSchemas = (options: CreateLocalizedSchemasOptions = {}) => {
  const maxLengthHint = (maxLength?: number) =>
    maxLength === undefined ? '' : ` Max ${maxLength} characters each.`;
  const descriptionSuffixHint = (suffix?: string) => (suffix ? ` ${suffix}` : '');
  const languageTagDescription = 'Locale code (agpwiki://locales).';
  const languageTagError =
    `Supported locale code (see agpwiki://locales). Qualifiers only for "pt-PT" and "zh-Hant".${options.languageTagMaxLength === undefined ? '' : ` Max ${options.languageTagMaxLength} characters.`}`;
  const localizedMapDescription = (label: string, schemaOptions?: LocalizedSchemaOptions) =>
    `${label.charAt(0).toUpperCase()}${label.slice(1)}, as a language map.${descriptionSuffixHint(schemaOptions?.descriptionSuffix)}${maxLengthHint(schemaOptions?.maxLength)}`;
  const localizedMapError = (label: string) =>
    `Expected ${label} to be a language-keyed map (e.g., {"en":"..."}). See agpwiki://locales.`;

  const invalidTypeKey = '__agpwiki_invalid_type__';
  const invalidLanguageSentinel = '__agpwiki_invalid_language_tag__';

  const makeLanguageTagSchema = (): LanguageTagSchemaGroup => {
    const base = z.preprocess(
      value => {
        if (value === null || value === undefined) return value;
        if (typeof value !== 'string') {
          return `${invalidLanguageSentinel}${typeof value}`;
        }
        return value;
      },
      z.string().superRefine((value, ctx) => {
        if (value.startsWith(invalidLanguageSentinel)) {
          ctx.addIssue({ code: 'custom', message: languageTagError });
        }
      })
    ) as z.ZodType<LanguageTag>;

    return {
      required: base.describe(languageTagDescription),
      optional: base.optional().describe(languageTagDescription),
      optionalNullable: base.nullable().optional().describe(languageTagDescription),
    };
  };

  const makeLocalizedMapSchemas = (
    label: string,
    schemaOptions?: LocalizedSchemaOptions
  ): LocalizedMapSchemaGroup => {
    const description = localizedMapDescription(label, schemaOptions);
    const base = z.preprocess(
      value => {
        if (value === null || value === undefined) return value;
        if (typeof value !== 'object' || Array.isArray(value)) {
          return { [invalidTypeKey]: String(value) };
        }
        return value;
      },
      z
        .record(z.string(), z.union([z.string(), z.null()]))
        .superRefine((value, ctx) => {
          if (Object.hasOwn(value, invalidTypeKey)) {
            ctx.addIssue({ code: 'custom', message: localizedMapError(label) });
          }
        })
        // JSON object keys are always strings, so propertyNames adds nothing.
        .meta({ propertyNames: undefined })
    ) as z.ZodType<LocalizedMap>;

    return {
      required: base.describe(description),
      optional: base.nullable().optional().describe(description),
    };
  };

  return {
    localizedTitleSchema: makeLocalizedMapSchemas('title', options.localized?.title),
    localizedBodySchema: makeLocalizedMapSchemas('body', options.localized?.body),
    localizedSummarySchema: makeLocalizedMapSchemas(
      'summary Markdown',
      options.localized?.summary
    ),
    localizedAssertionSchema: makeLocalizedMapSchemas(
      'plain-text assertion (not Markdown)',
      options.localized?.assertion
    ),
    localizedQuoteSchema: makeLocalizedMapSchemas(
      'plain-text quote (not Markdown)',
      options.localized?.quote
    ),
    localizedLocatorValueSchema: makeLocalizedMapSchemas(
      'locator value',
      options.localized?.locatorValue
    ),
    localizedLocatorLabelSchema: makeLocalizedMapSchemas(
      'locator label',
      options.localized?.locatorLabel
    ),
    localizedCheckResultsSchema: makeLocalizedMapSchemas(
      'check results Markdown',
      options.localized?.checkResults
    ),
    localizedNotesSchema: makeLocalizedMapSchemas('notes Markdown', options.localized?.notes),
    localizedCaptionSchema: makeLocalizedMapSchemas(
      'media caption (plain text)',
      options.localized?.caption
    ),
    localizedAltTextSchema: makeLocalizedMapSchemas(
      'media alternative text (plain text)',
      options.localized?.altText
    ),
    localizedRevisionSummarySchema: makeLocalizedMapSchemas(
      'revision summary',
      options.localized?.revSummary
    ),
    languageTagSchema: makeLanguageTagSchema(),
  };
};
