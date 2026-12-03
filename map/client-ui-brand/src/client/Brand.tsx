import type { ReactNode } from 'react'
import type { SidebarBrandMarkOwnerProps } from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { HeroBrandMarkOwnerProps } from '@deepseek-ai/dsh-client-ui-conversation/client'
import styles from './Brand.module.css'
import { BUILD_ORG_NAME } from './edition-env.ts'
import { BRAND_HEADLINE, communityEditionLabel, editionLine } from './edition.ts'

/** Optional overrides for rendering the Map Harness name block. */
export interface MapHarnessNameProps {
  /** Deploying organization name override (defaults to build-time `DSH_CLIENT_MAP_ORG_NAME`). */
  readonly orgName?: string
  /** Localized community fallback override (defaults to `communityEditionLabel()`). */
  readonly communityLabel?: string
}

/**
 * Render the Map Harness mark: a map-pin glyph drawn inline so the overlay
 * carries no binary asset and stays independent of upstream brand art.
 * The hero host also passes its own className to preserve mark geometry.
 * @param props - Host-supplied mark presentation.
 * @returns the map pin mark.
 */
export function MapHarnessMark(
  props: SidebarBrandMarkOwnerProps & Partial<Pick<HeroBrandMarkOwnerProps, 'className'>>,
): ReactNode {
  const { size, className } = props
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M12 2C7.9 2 4.5 5.3 4.5 9.4c0 5.4 6.6 12 7.5 12s7.5-6.6 7.5-12C19.5 5.3 16.1 2 12 2Z"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinejoin="round"
      />
      <circle cx="12" cy="9.4" r="2.6" fill="currentColor" />
    </svg>
  )
}

/**
 * Render the brand headline over its edition line (organization or community).
 * @param props - Optional org name or localized community label overrides.
 * @returns the two-line product name.
 */
export function MapHarnessName(props: MapHarnessNameProps = {}): ReactNode {
  return (
    <span className={styles['name']}>
      <span>{BRAND_HEADLINE}</span>
      <span className={styles['edition']}>{editionLine(props.orgName ?? BUILD_ORG_NAME, props.communityLabel ?? communityEditionLabel())}</span>
    </span>
  )
}
