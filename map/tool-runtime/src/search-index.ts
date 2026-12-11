/**
 * Hybrid lexical + bilingual GIS synonym search index over registered ToolPacks.
 *
 * Ranking combines three deterministic tiers:
 * (a) Exact tool-name or pack-id overrides at the top (prevents false-unavailable).
 * (b) Okapi BM25 lexical relevance over tokenized names, summaries, descriptions,
 *     keywords, and parameter property names.
 * (c) Compact Chinese-English GIS synonym lexicon expansion for cross-lingual recall.
 *
 * @module @map-harness/tool-runtime/search-index
 */
import type { SpatialToolSpec, ToolExposureTier, ToolPack, ToolPackRegistry } from './pack.ts'

/** Match classification tier surfaced alongside each search hit. */
export type ToolSearchMatchTier = 'exact-tool' | 'exact-pack' | 'lexical' | 'synonym'

/** Options narrowing or bounding a {@link HybridToolIndex.search} query. */
export interface ToolSearchOptions {
  /** Maximum results to return (default 10). */
  readonly limit?: number
  /** Restrict search to a single pack id. */
  readonly packId?: string
  /** Restrict search to a single exposure tier. */
  readonly exposure?: ToolExposureTier
  /** Include `'core'` tools in results (default true). */
  readonly includeCore?: boolean
}

/** Single ranked result returned by {@link HybridToolIndex.search}. */
export interface ToolSearchResult {
  /** Matched tool specification. */
  readonly tool: SpatialToolSpec
  /** Pack owning the matched tool. */
  readonly pack: ToolPack
  /** Composite deterministic ranking score (higher is more relevant). */
  readonly score: number
  /** Highest-priority tier that contributed to this match. */
  readonly matchTier: ToolSearchMatchTier
  /** Distinct normalized query/synonym terms matched in this tool. */
  readonly matchedTerms: readonly string[]
}

/** Compact bilingual Chinese-English GIS synonym groups. */
const GIS_SYNONYM_GROUPS: readonly (readonly string[])[] = [
  ['buffer', '缓冲区', '缓冲'],
  ['area', '面积'],
  ['intersect', 'intersection', '相交', '求交', '交集'],
  ['distance', '距离'],
  ['union', '合并', '并集'],
  ['difference', '差集', '擦除'],
  ['perimeter', '周长'],
  ['nearest', '最近', '最近邻', '临近'],
  ['contour', '等值线', '等高线'],
  ['basemap', '底图'],
  ['imagery', 'wayback', '影像', '历史影像', '卫星影像'],
  ['compare', 'change', '对比', '比较', '变化检测', '变化'],
  ['markup', 'annotation', '标注', '批注', '标记'],
  ['aoi', '选区', '感兴趣区', '研究区'],
  ['style', 'symbol', '样式', '符号'],
  ['layer', '图层'],
  ['undo', '撤销'],
  ['patch', '补丁'],
  ['catalog', '目录', '资源目录'],
  ['register', '注册'],
  ['import', '导入'],
  ['export', '导出'],
  ['save', '保存'],
  ['accessibility', 'run_submit', '可达性', '等时圈', '路网'],
  ['stats', 'statistics', '统计'],
  ['hotspot', '热点'],
  ['autocorrelation', '自相关'],
  ['cluster', '聚类'],
  ['flow', '流向'],
  ['attribution', '归因'],
  ['forecast', '预测'],
  ['scenario', '情景'],
  ['allocate', 'location_allocate', '选址'],
  ['viz', 'visualization', '可视化'],
  ['density', '热力图', '核密度'],
  ['classify', '分类'],
  ['terrain', '地形'],
  ['viewshed', '视域'],
  ['line_of_sight', '通视'],
  ['slope', '坡度'],
  ['stream', 'realtime', '实时流'],
  ['scale', 'tile', '切片', '分块'],
]

/** Secondary related-family links so broad queries ("统计", "地形", "viz", "undo/patch") also recall siblings. */
const GIS_RELATED_FAMILIES: readonly (readonly string[])[] = [
  ['stats', 'hotspot', 'autocorrelation', 'cluster', 'flow', '统计', '热点', '自相关', '聚类', '流向'],
  ['attribution', 'forecast', 'scenario', 'allocate', '归因', '预测', '情景', '选址'],
  ['viz', 'density', 'classify', '热力图', '核密度', '分类'],
  ['terrain', 'viewshed', 'line_of_sight', 'slope', '地形', '视域', '通视', '坡度'],
  ['undo', 'patch', '撤销', '补丁'],
  ['catalog', 'register', '目录', '注册'],
  ['import', 'export', '导入', '导出'],
]

const CJK_CHAR_RE = /[\u4e00-\u9fff]/u
const CJK_RUN_RE = /[\u4e00-\u9fff]+/gu
const ASCII_TOKEN_RE = /[A-Za-z0-9]+/gu

/** Precomputed lookup tables from normalized terms to concept ids and Chinese lexicon substrings. */
interface LexiconLookup {
  readonly exactConcepts: ReadonlyMap<string, readonly string[]>
  readonly relatedConcepts: ReadonlyMap<string, readonly string[]>
  readonly cjkTerms: readonly string[]
}

const LEXICON: LexiconLookup = (() => {
  const exact = new Map<string, string[]>()
  const related = new Map<string, string[]>()
  const cjkSet = new Set<string>()

  const addMapping = (map: Map<string, string[]>, term: string, concept: string): void => {
    const key = term.toLowerCase()
    const list = map.get(key)
    if (list === undefined) {
      map.set(key, [concept])
    } else if (!list.includes(concept)) {
      list.push(concept)
    }
    if (CJK_CHAR_RE.test(key) && key.length >= 2) {
      cjkSet.add(key)
    }
  }

  GIS_SYNONYM_GROUPS.forEach((group, idx) => {
    const concept = `__syn_g${idx}`
    for (const term of group) {
      addMapping(exact, term, concept)
    }
  })

  GIS_RELATED_FAMILIES.forEach((family, idx) => {
    const concept = `__syn_f${idx}`
    for (const term of family) {
      addMapping(related, term, concept)
    }
  })

  // Longest CJK lexicon terms first for deterministic extraction.
  const cjkTerms = [...cjkSet].sort((a, b) => b.length - a.length || (a < b ? -1 : a > b ? 1 : 0))
  return { exactConcepts: exact, relatedConcepts: related, cjkTerms }
})()

/** Tokenize a mixed Chinese/English/identifier string into deduplicated lexical tokens (preserving order/counts). */
function tokenizeText(input: string): string[] {
  const trimmed = input.trim()
  if (trimmed.length === 0) return []
  const tokens: string[] = []

  // Preserve compound snake_case / kebab-case / dot / colon identifiers as full tokens too.
  for (const word of trimmed.split(/[\s,;:()[\]{}"'`]+/u)) {
    const lower = word.toLowerCase()
    if (lower.length === 0) continue
    if (/[_.:/-]/u.test(lower) && /^[a-z0-9_.:/-]+$/u.test(lower)) {
      tokens.push(lower)
      // Emit contiguous snake_case sub-compounds (e.g. `geo_line_of_sight` -> `line_of_sight`).
      if (lower.includes('_')) {
        const parts = lower.split('_').filter(p => p.length > 0)
        if (parts.length >= 3 && parts.length <= 8) {
          for (let start = 0; start < parts.length; start += 1) {
            for (let end = start + 2; end <= parts.length; end += 1) {
              if (start === 0 && end === parts.length) continue
              tokens.push(parts.slice(start, end).join('_'))
            }
          }
        }
      }
    }
    // Split camelCase boundaries before extracting ASCII runs.
    const decamel = word.replace(/([a-z0-9])([A-Z])/gu, '$1 $2').toLowerCase()
    const asciiMatches = decamel.match(ASCII_TOKEN_RE)
    if (asciiMatches !== null) {
      for (const m of asciiMatches) {
        if (m.length > 0) tokens.push(m)
      }
    }
    const cjkRuns = lower.match(CJK_RUN_RE)
    if (cjkRuns !== null) {
      for (const run of cjkRuns) {
        tokens.push(run)
        for (const lexTerm of LEXICON.cjkTerms) {
          if (run.includes(lexTerm)) {
            tokens.push(lexTerm)
          }
        }
        if (run.length >= 2) {
          for (let i = 0; i <= run.length - 2; i += 1) {
            tokens.push(run.slice(i, i + 2))
          }
        }
        if (run.length === 1) {
          tokens.push(run)
        }
      }
    }
  }

  return tokens
}

/** Extract parameter property names recursively from a JSON Schema parameters object. */
function extractParamNames(parameters: Record<string, unknown>): string[] {
  const names: string[] = []
  const visited = new Set<object>()
  const queue: unknown[] = [parameters]

  while (queue.length > 0) {
    const current = queue.pop()
    if (current === null || typeof current !== 'object') continue
    if (visited.has(current)) continue
    visited.add(current)

    if (Array.isArray(current)) {
      for (const item of current) queue.push(item)
      continue
    }

    const record = current as Record<string, unknown>
    const props = record['properties']
    if (props !== null && typeof props === 'object' && !Array.isArray(props)) {
      for (const [key, child] of Object.entries(props as Record<string, unknown>)) {
        names.push(key)
        queue.push(child)
      }
    }
    if (record['items'] !== undefined) queue.push(record['items'])
    if (Array.isArray(record['oneOf'])) {
      for (const branch of record['oneOf']) queue.push(branch)
    }
    if (Array.isArray(record['anyOf'])) {
      for (const branch of record['anyOf']) queue.push(branch)
    }
  }

  return names
}

/** Expand a weighted token map into weighted exact and related GIS concept maps. */
function expandWeightedConcepts(termWeights: ReadonlyMap<string, number>): {
  readonly exactConcepts: Map<string, number>
  readonly relatedConcepts: Map<string, number>
} {
  const exactConcepts = new Map<string, number>()
  const relatedConcepts = new Map<string, number>()
  for (const [token, weight] of termWeights) {
    const ex = LEXICON.exactConcepts.get(token)
    if (ex !== undefined) {
      for (const c of ex) {
        exactConcepts.set(c, (exactConcepts.get(c) ?? 0) + weight)
      }
    }
    const rel = LEXICON.relatedConcepts.get(token)
    if (rel !== undefined) {
      for (const c of rel) {
        relatedConcepts.set(c, (relatedConcepts.get(c) ?? 0) + weight)
      }
    }
  }
  return { exactConcepts, relatedConcepts }
}

/** Expand a query token list into deduplicated exact and related GIS concept sets. */
function expandConcepts(tokens: readonly string[]): {
  readonly exactConcepts: Set<string>
  readonly relatedConcepts: Set<string>
} {
  const exactConcepts = new Set<string>()
  const relatedConcepts = new Set<string>()
  for (const token of tokens) {
    const ex = LEXICON.exactConcepts.get(token)
    if (ex !== undefined) {
      for (const c of ex) exactConcepts.add(c)
    }
    const rel = LEXICON.relatedConcepts.get(token)
    if (rel !== undefined) {
      for (const c of rel) relatedConcepts.add(c)
    }
  }
  return { exactConcepts, relatedConcepts }
}

interface IndexedDocument {
  readonly tool: SpatialToolSpec
  readonly pack: ToolPack
  readonly lowerName: string
  readonly lowerPackId: string
  readonly termWeights: ReadonlyMap<string, number>
  readonly exactConcepts: ReadonlyMap<string, number>
  readonly relatedConcepts: ReadonlyMap<string, number>
  readonly docLength: number
}

const BM25_K1 = 1.5
const BM25_B = 0.75

/**
 * Deterministic 3-tier hybrid search index over registered {@link ToolPack}s.
 */
export class HybridToolIndex {
  private docs: IndexedDocument[] = []
  private docFreq = new Map<string, number>()
  private avgDocLength = 1
  private unsubscribeRegistry: (() => void) | undefined

  /**
   * Build an index, optionally synchronized automatically with a {@link ToolPackRegistry}.
   * @param registry - optional pack registry to index and subscribe to.
   */
  constructor(registry?: ToolPackRegistry) {
    if (registry !== undefined) {
      this.bindRegistry(registry)
    }
  }

  /**
   * Bind this index to a {@link ToolPackRegistry} and rebuild whenever packs change.
   * @param registry - registry to mirror.
   * @returns a disposer that detaches the registry subscription.
   */
  bindRegistry(registry: ToolPackRegistry): () => void {
    this.unsubscribeRegistry?.()
    this.rebuild(registry.listPacks())
    const off = registry.onChange(() => {
      this.rebuild(registry.listPacks())
    })
    this.unsubscribeRegistry = off
    return off
  }

  /**
   * Rebuild the index from an explicit list of {@link ToolPack}s.
   * @param packs - packs to index.
   */
  rebuild(packs: readonly ToolPack[]): void {
    const nextDocs: IndexedDocument[] = []
    const nextDf = new Map<string, number>()
    let totalLength = 0

    for (const pack of packs) {
      const packTokens = tokenizeText(`${pack.id} ${pack.title} ${pack.description} ${pack.keywords.join(' ')}`)
      for (const spec of pack.tools) {
        const paramNames = extractParamNames(spec.definition.parameters)
        const termWeights = new Map<string, number>()

        const addWeightedTokens = (tokens: readonly string[], weight: number): void => {
          for (const token of tokens) {
            termWeights.set(token, (termWeights.get(token) ?? 0) + weight)
          }
        }

        addWeightedTokens(tokenizeText(spec.definition.name), 3.0)
        addWeightedTokens(tokenizeText(spec.keywords.join(' ')), 2.5)
        addWeightedTokens(tokenizeText(spec.summary), 2.0)
        addWeightedTokens(tokenizeText(spec.definition.description), 1.2)
        addWeightedTokens(tokenizeText(paramNames.join(' ')), 1.3)
        addWeightedTokens(packTokens, 0.8)

        const { exactConcepts, relatedConcepts } = expandWeightedConcepts(termWeights)

        let docLength = 0
        for (const [term, w] of termWeights) {
          docLength += w
          nextDf.set(term, (nextDf.get(term) ?? 0) + 1)
        }
        totalLength += docLength

        nextDocs.push({
          tool: spec,
          pack,
          lowerName: spec.definition.name.toLowerCase(),
          lowerPackId: pack.id.toLowerCase(),
          termWeights,
          exactConcepts,
          relatedConcepts,
          docLength: Math.max(docLength, 1),
        })
      }
    }

    this.docs = nextDocs
    this.docFreq = nextDf
    this.avgDocLength = nextDocs.length > 0 ? totalLength / nextDocs.length : 1
  }

  /**
   * Search indexed tools using exact overrides, BM25 lexical matching, and GIS synonym recall.
   * @param query - user or model search string (English, Chinese, or mixed).
   * @param options - optional filters and result limit.
   * @returns deterministically ordered matching tool results.
   */
  search(query: string, options: ToolSearchOptions = {}): ToolSearchResult[] {
    const limit = Math.max(1, options.limit ?? 10)
    const includeCore = options.includeCore ?? true
    const normalizedQuery = query.trim().toLowerCase()

    const candidates = this.docs.filter((doc) => {
      if (!includeCore && doc.tool.exposure === 'core') return false
      if (options.exposure !== undefined && doc.tool.exposure !== options.exposure) return false
      if (options.packId !== undefined && doc.pack.id !== options.packId) return false
      return true
    })

    if (candidates.length === 0) return []

    // Browsing a specific pack with an empty query returns all tools in that pack deterministically.
    if (normalizedQuery.length === 0) {
      if (options.packId === undefined) return []
      return candidates
        .slice()
        .sort((a, b) => compareStrings(a.tool.definition.name, b.tool.definition.name))
        .slice(0, limit)
        .map((doc) => ({
          tool: doc.tool,
          pack: doc.pack,
          score: 1,
          matchTier: 'exact-pack' as const,
          matchedTerms: [doc.pack.id],
        }))
    }

    const rawParts = normalizedQuery.split(/[\s,;:]+/u).filter(p => p.length > 0)
    const queryTokens = [...new Set(tokenizeText(normalizedQuery))]
    const queryConcepts = expandConcepts(queryTokens)
    const docCount = Math.max(this.docs.length, 1)

    const scored: ToolSearchResult[] = []

    for (const doc of candidates) {
      let tier: ToolSearchMatchTier | undefined
      let exactBoost = 0
      const matched = new Set<string>()

      // Tier (a): Exact tool name or pack id override at the top (prevents false-unavailable).
      if (doc.lowerName === normalizedQuery) {
        tier = 'exact-tool'
        exactBoost = 10_000
        matched.add(doc.tool.definition.name)
      } else if (rawParts.includes(doc.lowerName)) {
        tier = 'exact-tool'
        exactBoost = 8_000
        matched.add(doc.tool.definition.name)
      } else if (doc.lowerPackId === normalizedQuery) {
        tier = 'exact-pack'
        exactBoost = 5_000
        matched.add(doc.pack.id)
      } else if (rawParts.includes(doc.lowerPackId)) {
        tier = 'exact-pack'
        exactBoost = 4_000
        matched.add(doc.pack.id)
      }

      // Tier (b): Okapi BM25 lexical matching.
      let bm25Score = 0
      for (const token of queryTokens) {
        const tf = doc.termWeights.get(token)
        if (tf === undefined || tf <= 0) continue
        const df = this.docFreq.get(token) ?? 1
        const idf = Math.log(1 + (docCount - df + 0.5) / (df + 0.5))
        const normTf = (tf * (BM25_K1 + 1)) / (tf + BM25_K1 * (1 - BM25_B + BM25_B * (doc.docLength / this.avgDocLength)))
        bm25Score += idf * normTf
        matched.add(token)
      }

      // Substring rescue for partial identifier queries (e.g. "line_of_sight" or "viewshed").
      if (bm25Score === 0 && exactBoost === 0 && normalizedQuery.length >= 3 && doc.lowerName.includes(normalizedQuery)) {
        bm25Score += 2.5
        matched.add(normalizedQuery)
      }

      // Tier (c): Chinese-English GIS synonym lexicon recall (weighted by document field strength).
      let synonymScore = 0
      for (const concept of queryConcepts.exactConcepts) {
        const docConceptWeight = doc.exactConcepts.get(concept)
        if (docConceptWeight !== undefined) {
          synonymScore += 3.0 * (1 + Math.log1p(docConceptWeight))
        }
      }
      for (const concept of queryConcepts.relatedConcepts) {
        const docConceptWeight = doc.relatedConcepts.get(concept)
        if (docConceptWeight !== undefined) {
          synonymScore += 0.9 * (1 + Math.log1p(docConceptWeight))
        }
      }

      const totalScore = exactBoost + bm25Score + synonymScore
      if (totalScore <= 0) continue

      if (tier === undefined) {
        tier = bm25Score > 0 ? 'lexical' : 'synonym'
      }
      if (synonymScore > 0 && matched.size === 0) {
        for (const token of queryTokens) {
          if (LEXICON.exactConcepts.has(token) || LEXICON.relatedConcepts.has(token)) {
            matched.add(token)
          }
        }
      }

      scored.push({
        tool: doc.tool,
        pack: doc.pack,
        score: Math.round(totalScore * 1_000_000) / 1_000_000,
        matchTier: tier,
        matchedTerms: [...matched],
      })
    }

    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score
      return compareStrings(a.tool.definition.name, b.tool.definition.name)
    })

    return scored.slice(0, limit)
  }
}

/** Locale-independent code-unit string comparison for deterministic ranking tie-breaks. */
function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}
