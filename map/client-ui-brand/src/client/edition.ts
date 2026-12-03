/**
 * Brand title and edition line shared by the sidebar occupant and the Web
 * build title. The edition line names the deploying organization only when a
 * private build supplies `DSH_CLIENT_MAP_ORG_NAME`; every tracked artifact and
 * public build shows the community edition instead.
 */

/** Product headline shown in every edition. */
export const BRAND_HEADLINE = 'Map Harness'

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
