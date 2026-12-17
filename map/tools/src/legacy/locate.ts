import { places } from './places.ts'

/** Opt-in offline navigation, never an implicit substitute for an address geocoder. */
export function locateOffline(query: string, bbox?: readonly number[]) {
  const matches = places.filter(([name, x, y]) =>
    name.includes(query) && (!bbox || (x >= bbox[0]! && x <= bbox[2]! && y >= bbox[1]! && y <= bbox[3]!)))
  const rank = (name: string) => {
    if (name === query) return 0
    return name.startsWith(query) ? 1 : 2
  }
  matches.sort(([a], [b]) => rank(a) - rank(b))
  const candidates = matches.slice(0, 5).map(([name, x, y]) => ({ name, point: [x, y] }))
  return {
    query,
    ...(bbox ? { bbox: [...bbox] } : {}),
    provider: 'ai-map-offline',
    crs: 'geographic (datum unverified)',
    found: candidates.length,
    candidates,
    ...(matches.length > candidates.length ? { more_available: true } : {}),
    limitations: ['Approximate AI-Map administrative navigation hints only; not surveyed positions, addresses or boundaries. Use a bbox to disambiguate names.'],
  }
}
