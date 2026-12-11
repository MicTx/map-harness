/**
 * Dictionary entries for the core `@map-harness/tool-runtime` meta-tools
 * (`tool_search`, `tool_activate`, `spatial_pipeline`), kept separate from
 * {@link TOOL_CARD_DICTIONARY} so host spatial catalog parity checks stay exact.
 * @module @map-harness/map-container/tool-cards/dictionary-runtime
 */
import { entry, field, type PresentationEntry } from './entry.ts'
import { countOf, enumOf, fieldListOf, idOf, lengthOf, textOf, yesNoOf } from './format.ts'

const EXPOSURE_LABELS = { progressive: '按需激活', all: '全量加载' }
const ATOMICITY_LABELS = { atomic: '原子回滚', 'best-effort': '尽最大努力' }

/** Tool-runtime meta-tool card entries. */
export const RUNTIME_ENTRIES = {
  tool_search: entry('检索空间工具', 'search',
    [field('关键词', 'query', textOf), field('工具包', 'pack_id', idOf)],
    [field('命中数', 'totalMatches', v => countOf(v, '个')), field('暴露模式', 'exposureMode', v => enumOf(v, EXPOSURE_LABELS))]),
  tool_activate: entry('激活工具包', 'other',
    [field('工具包', 'packs', fieldListOf), field('工具', 'tools', fieldListOf)],
    [field('已激活工具包', 'activatedPacks', fieldListOf), field('可用工具', 'availableTools', v => lengthOf(v, '个'))]),
  spatial_pipeline: entry('执行空间流水线', 'execute',
    [field('步骤数', 'steps', v => lengthOf(v, '步')), field('原子性', 'atomicity', v => enumOf(v, ATOMICITY_LABELS))],
    [field('成功步数', 'succeededCount', v => countOf(v, '步')), field('失败步数', 'failedCount', v => countOf(v, '步')), field('已回滚', 'rolledBack', yesNoOf), field('最终版本', 'finalRevision', idOf)]),
} satisfies Record<string, PresentationEntry>
