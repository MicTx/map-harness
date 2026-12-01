/** Enter-to-submit handlers for text inputs that host IME composition. */

import type { KeyboardEvent } from 'react'

/** Composition and key handlers to spread onto one text input. */
export interface ImeSubmitHandlers {
  readonly onCompositionStart: () => void
  readonly onCompositionEnd: () => void
  readonly onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void
}

/**
 * Submit on Enter unless an IME composition consumes the key.
 * @param composingRef - Composition flag the handlers own while the input composes.
 * @param submit - Called for an Enter that no IME consumes, after the default is prevented.
 * @returns Handlers to spread onto the input.
 */
export function imeSubmitHandlers(composingRef: { current: boolean }, submit: () => void): ImeSubmitHandlers {
  return {
    onCompositionStart: () => { composingRef.current = true },
    onCompositionEnd: () => { composingRef.current = false },
    onKeyDown: (e) => {
      if (e.key === 'Enter' && !composingRef.current && !e.nativeEvent.isComposing && Reflect.get(e.nativeEvent, 'keyCode') !== 229) {
        e.preventDefault()
        submit()
      }
    },
  }
}
