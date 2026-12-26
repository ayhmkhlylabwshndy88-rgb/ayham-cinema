import { en, type TranslationKey } from '../i18n/translations';
import type { useI18n } from '../i18n/I18nContext';

type Translate = ReturnType<typeof useI18n>['t'];

const knownErrorCodes = new Set(Object.keys(en).filter((key) => key.startsWith('errors.')).map((key) => key.slice(7)));

export function errorMessage(t: Translate, code: string | undefined | null): string {
  if (code && knownErrorCodes.has(code)) return t(`errors.${code}` as TranslationKey);
  if (code && /^HTTP_\d{3}$/.test(code)) {
    const specific = `errors.${code}`;
    if (knownErrorCodes.has(code)) return t(specific as TranslationKey);
    return t('errors.INTERNAL_ERROR');
  }
  return t('errors.UNKNOWN');
}

/** Error carrying a translation code plus an optional technical detail string. */
export class CodedError extends Error {
  constructor(
    public code: string,
    public detail?: string,
  ) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'CodedError';
  }
}

export function toCodedError(error: unknown, fallbackCode = 'UNKNOWN'): CodedError {
  if (error instanceof CodedError) return error;
  if (error && typeof error === 'object' && 'code' in error && typeof (error as { code: unknown }).code === 'string') {
    const detail = 'detail' in error && typeof (error as { detail?: unknown }).detail === 'string' ? (error as { detail: string }).detail : undefined;
    return new CodedError((error as { code: string }).code, detail);
  }
  const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return new CodedError(fallbackCode, detail);
}
