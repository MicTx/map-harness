/**
 * Brand title and edition line shared by the sidebar occupant and the Web
 * build title. The edition line names the deploying organization only when a
 * private build supplies `DSH_CLIENT_MAP_ORG_NAME`; every tracked artifact and
 * public build shows the community edition instead.
 */

/** Product headline shown in every edition. */
export const BRAND_HEADLINE = 'Map Harness'

const TITLE_SEPARATOR = ' — '
const DSH_PRODUCT_PATTERN = /(?:^|[^A-Za-z0-9_])DSH(?:$|[^A-Za-z0-9_])/

/**
 * Rewrite generic DSH fallback browser titles (`DSH 本地构建`, `DSH Local Build`,
 * or `<session> — DSH ...`) to use {@link BRAND_HEADLINE} while preserving any
 * active session prefix or explicit custom title.
 *
 * @param title - Current `document.title` string read from the browser tab.
 * @returns Normalized title carrying `Map Harness` when a generic DSH fallback was present.
 */
export function normalizeDocumentTitle(title: string): string {
  const trimmed = title.trim()
  if (trimmed === '') return BRAND_HEADLINE
  const separatorIndex = trimmed.lastIndexOf(TITLE_SEPARATOR)
  if (separatorIndex === -1) {
    return DSH_PRODUCT_PATTERN.test(trimmed) ? BRAND_HEADLINE : trimmed
  }
  const sessionPrefix = trimmed.slice(0, separatorIndex)
  const productSuffix = trimmed.slice(separatorIndex + TITLE_SEPARATOR.length)
  if (!DSH_PRODUCT_PATTERN.test(productSuffix)) return trimmed
  return `${sessionPrefix}${TITLE_SEPARATOR}${BRAND_HEADLINE}`
}

/** Edition line used for Chinese locales and standalone public metadata. */
export const COMMUNITY_EDITION = '社区版'

/** Edition line used when the document language is non-Chinese. */
export const COMMUNITY_EDITION_EN = 'Community edition'

/**
 * Resolve the localized community edition label from an explicit language code
 * or the active document language.
 * @param lang - BCP-47 language tag override, defaulting to `document.documentElement.lang`.
 * @returns `'社区版'` for `'zh'` tags, otherwise `'Community edition'`.
 */
export function communityEditionLabel(lang?: string): string {
  const resolved = (lang ?? (typeof document !== 'undefined' ? document.documentElement.lang : '')).trim().toLowerCase()
  return resolved.startsWith('zh') ? COMMUNITY_EDITION : COMMUNITY_EDITION_EN
}

/**
 * Resolve the edition line from an organization name.
 * @param orgName - deploying organization name, or undefined/blank for public builds.
 * @param communityLabel - localized community fallback label when no organization is configured.
 * @returns the trimmed organization name, or the community edition label.
 */
export function editionLine(orgName: string | undefined, communityLabel = COMMUNITY_EDITION): string {
  const trimmed = orgName?.trim() ?? ''
  return trimmed === '' ? communityLabel : trimmed
}
