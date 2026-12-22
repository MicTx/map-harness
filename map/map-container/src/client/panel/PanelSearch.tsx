/** Shared search field for map layers and annotations. */
import { useRef, useState, type ReactNode } from 'react'
import { Button, IconCloseFillRegular, IconSearchOutlineRegular, Input } from '@deepseek-ai/dsh-client-ui-primitives/client'

/**
 * Keep a focused search available when the collection shrinks.
 * @param props - Collection size, localized labels and controlled query.
 * @returns The filter field for long lists or active searches.
 */
export function PanelSearch({ count, label, clearLabel, value, onChange }: {
  readonly count: number
  readonly label: string
  readonly clearLabel: string
  readonly value: string
  readonly onChange: (query: string) => void
}): ReactNode {
  const input = useRef<HTMLInputElement>(null)
  const [focused, setFocused] = useState(false)
  if (count <= 4 && !value && !focused) return null
  function clear(): void {
    input.current?.focus()
    onChange('')
  }
  return (
    <div data-map-search-field="" onFocus={() => setFocused(true)}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false) }}>
      <Input ref={input} type="search" data-map-panel-search="" className="map-panel-search"
        icon={<IconSearchOutlineRegular size={16} />} aria-label={label} placeholder={label}
        value={value} onInput={event => onChange(event.currentTarget.value)}
        onKeyDown={event => {
          if (event.key !== 'Escape' || event.nativeEvent.isComposing || !value) return
          event.preventDefault()
          event.stopPropagation()
          clear()
        }} />
      {value && <Button type="button" variant="ghost" size="sm" data-map-panel-icon="" data-map-search-clear=""
        aria-label={clearLabel} title={clearLabel} onClick={clear}>
        <IconCloseFillRegular size={16} />
      </Button>}
    </div>
  )
}
