# 空间上下文循环

`@map-harness/spatial-context` 拥有空间上下文循环：DecisionFrame 领域、权威 `decisionFrame` session 投影、有界 pre-step 快照注入、版本化方法卡与任务预算账本。

## 面与组合

| 面 | 入口 | 挂载方 | 注册 |
|---|---|---|---|
| Host | `@map-harness/spatial-context` | map-web patch insert 行 `spatial-context` | `decisionFrame` 投影与 `spatialContext` 服务（任务预算、帧读取、快照准入与可见快照索引） |
| Agent 监听器 | `@map-harness/spatial-context/agent` | map-web host fallback `spatial-context-agent-fallback`；可选 preset 行 `spatial-context-agent` | `agent/pre-step` 监听器 |

host 投影是帧折叠的前提。map-web fallback 为未挂载监听器的 preset（含已安装的用户 preset）提供上下文，从不改写它们的文件。preset 同时挂载监听器时，其内层 waterfall 决定负责准入与自己的预算：外层监听器既不重复快照，也不绕过上下文字节拒绝。请求内的准入标记经 decision spread 保留，但不写入 Session 事件。

## 领域与权限分离

- **GoalContract** — 只由被接受的 real `user/message` 事件推进（`source.kind === 'user'`）。插件 user-role context、模型输出与工具结果永远不能授权目标，无论引用哪个 seq。每个被接受的 real user message 提升 `goalRevision`，并由其 source seq 重新派生 `questionId`。可信 UI 的结构化字段没有上游扩展点，除非新增事件类型；本循环不新增事件类型，该 seam 被记录，不伪造。
- **PlanState** — 只由被接受的 `decision_update` 结果写入，其 `decision-change` meta 引用当前 `goalRevision` 与 `expectedPlanRevision`。模型解释保持暂定；`decision_update` handler 与投影 fold 执行同一组冲突检查（`goal-revision-stale`、`plan-revision-conflict`、`unknown-evidence-ref`），因此旧运行永远不能覆盖新目标。
- **EvidenceLedger** — 只从已结算的空间工具结果折叠：`analysis-result`/`catalog-result`/`map-save-receipt` 记录成为带 `succeeded` 状态的有界条目；失败结果折叠为无适用记录的 `failed-tool` 条目。模型不能以断言把证据标为完成。每条保留记录上报的 headline 值（至多 `MAX_EVIDENCE_METRICS` 条，名称与字符串值截断到 `MAX_EVIDENCE_TEXT_CHARS`）、记录自身的 claim 级别（若有）以及结算时的 goal revision，使后续步骤或重建基线可以引用结果本身。快照把它们渲染为 `name=value unit` 与 `claim=<level>`，并标注在更早目标下结算的证据。账本不记录 map revision，因为记录本身不携带。
- **mapRevision** — 权威地图表达 revision 是 `mapContainer` 投影的 revision 计数器；快照将其渲染为只读事实。样式/视图变化不使数值证据失效；目标、输入或方法变化经 plan 重新打开适用性。
- **更广的分析家族** — 账本折叠每个统一空间工具真实的 `tool/result.meta` 协议：`spatial-stat`、`spatial-decision`、`viz-style`、`accessibility-run`、`spatial-terrain` 与 `spatial-scale` 记录经有界消费者侧 reader 解码，并钉住生产者精确的 schema 版本/kind；条目保留记录自身的 status 与 refs。非终态的可达性 run 保持 `unknown` 并附显式未终态 limitation——绝不算成功；`indeterminate` 的视线或坡度同样折叠为 `unknown`。`terrain_slope` 记录保留平均与最大坡度及缺测格数。地图 mutation 只计预算（地图投影拥有它们）。折叠名册由 parity 测试钉住 `SPATIAL_MCP_TOOL_NAMES`；`analysis-result` reader 的工具名单钉住 map-tools geo 名册，parity 测试为每个列出的工具解码一条生产者构造的记录。

`decisionFrame` 状态代次是 `DECISION_FRAME_STATE_VERSION`（2）。来自其他代次的投影缓存行被丢弃，帧从 Session 日志重新折叠，两个方向都如此。

- **地图事实** — 快照的地图块由当前投影组合：逐层可见性（`显示/隐藏`，超过 8 条截断并显式说明）、视窗（center/zoom/wkid）与研究 AOI（name + bounding ring）渲染为三条不同行——视窗绝不与 AOI 混同，未设置 AOI 会被明说。未结算的空间调用以 pending 计数出现。撤销的图层就是消失：组合读取撤销后的权威状态。当地图容器的 `mapViewport` 注册表持有浏览器落定的相机时，投影视窗之后跟一行 `用户视窗`（center、zoom、visible extent、wkid、2D/3D），一行 `地图环境` 说明 mode 与权威底图及兼容注记标题（组合 fixture 为 `Fixture Basemap + Fixture Labels`；显式注记可以缺失）。增量只在用户移动相机后重复 `用户视窗` 行。

提交协议与地图容器一致：mutation 工具先校验候选再返回；只有成功、配对、首次结算的结果才折叠；版本未知、未配对、重复与过期记录保持先前状态不变，并记录有界只读诊断。未知 `decision-change` 版本是只读拒绝——相关领域写入被阻止，绝不取默认值。

## 注入算法

Agent 监听器先调用 `next()`。拒绝或空的首步不发起模型请求。继续时将认领消息和当前作用域的预算交给 Host。Host 按以下规则决定准入，Agent 检查取消并将获准的快照或通知插在认领批次之后。

1. 读取权威帧和地图事实，将认领批次中的真实用户消息用作暂定目标。每步按 Session 复查不同目录引用的可用性，并保留[治理审计](spatial-governance.md)。
2. 当前目标没有可见基线时，组合包含目标、计划、地图、资源、证据、方法卡、停止建议和预算的有界基线。否则组合增量，列出该目标最新可见快照之后结算的事实，以及相对最新可见文本发生变化的图层、视觉候选、视觉变化候选、AOI、用户视窗与停止建议。耗时计数本身不触发增量。
3. 按可见正文 digest 去重。字节预算必须同时容纳快照和固定形式的预算通知。快照放不下时注入仍装得下且尚不可见的通知，提示后续事实不再到达并按 `partial` 交付。通知正文跨目标去重，快照不截断。

注入状态只在投影从已接受日志折叠快照 `user/message` 时更新——仅组合永远不确认注入，准入前取消使 goal、plan 与注入状态保持不变。

Host 按 Session 实例维护可丢弃的内存索引，保存各目标的基线存在性和最新快照 seq、可见 digest、每种跟踪行的最新文本。尾部追加只扫描新增节点。首次读取或 `surface.contentGeneration` 变化时重建，替换节点和历史快照以事件 seq 判定新旧。索引不保留普通消息，也不写入日志或检查点。

工具可用性来自当前请求的工具 schema，而不是快照中的第二份名单。方法指导不声称工具已挂载；缺失工具保持显式缺口。owner-local `tests/expected/context-entry.json` 快照对照被准入的 Session 消息与作用域预算检查模型请求指导。

## 方法卡与停止条件

受控集合有十一张卡：`visualization`，其指导调用 `viz_recommend` 做数据驱动选择；两张视觉卡 `visual-candidates` 与 `visual-change-candidates`；`locate`（定位）、`topology`（拓扑与几何量算：缓冲、面积、相交、距离、包含）与 `evidence-check`（证据检查）；以及分析家族 `network`（路网）、`statistics`（统计）、`spatiotemporal`（时空）、`site-selection`（选址预测）、`terrain`（地形）。每张卡携带 triggers、required data、scale、tool families、preconditions、outputs、misjudgments、stop conditions、applicability 与 version（`METHOD_CARD_SET_VERSION`）；快照渲染 required data、preconditions、outputs、stop conditions 与 misjudgments。

选择是确定性且有界的，每份快照至多 `MAX_RENDERED_CARDS`（4）张。CJK triggers 按子串匹配；ASCII triggers 按整词匹配，因此 `contain` 不会在 `container` 内触发。evidence-check 卡需要已结算证据，但因果措辞（`因果`、`导致`、`归因`、`影响因素`）除外——它在任何证据出现前就选中该卡；它排第一，因为它守住结论。当前问题选中的卡排在其后，然后是被接受 plan 在 `methods` 中按 card id 点名的卡：plan 把方法带过「继续」这类追问，因属于模型的候选而排当前问题之后。其余保持可发现，不注入。`locate` 覆盖计数问题：要求研究区、去重与已声明的 POI 来源覆盖，之后才报告数字。卡提醒模型条件，绝不宣称分析已发生；检索到的外部材料不能覆盖卡所声明的执行规则。负向指导是契约的一部分：缓冲永不冒充路网，未知 CRS 拒绝，没有正分母的比率不是比率，相关永不冒充因果，视锥不是 viewshed。

`evaluateStops` 渲染诚实的建议：`blocked` 表示受阻缺口，`not_applicable` 表示缺少必需数据且无证据结算，`partial` 表示开放缺口但有部分证据，`budget` 表示计数器耗尽。`unknown`/`not_applicable`/`partial`/`blocked` 证据永不渲染为成功。每个被接受的 real user message 都提升 goal revision，包括追问；为更早 revision 编写的 plan 继续计入其缺口，plan 行与建议都把它标注为为更早目标编写，并点名新更新必须引用的 `goal_revision`。

`decision_update` 引用在账本中缺失时以 `UNKNOWN_EVIDENCE_REF` 拒绝。账本已满且引用早于最旧条目时，详情报告它已被逐出并点名最旧保留 seq；否则报告该引用从未结算。

## 预算

`BudgetConfig` 是经校验的插件 config（任一面上的 `budget`）：`maxModelSteps`、`maxMetaBytes`、`maxContextBytes`、`maxScanFeatures`、`maxElapsedMs`、`maxGapRetries`。`maxModelSteps` 没有默认值：步骤被计数并渲染为 `steps N/不限`，但除非 composition 设置，从不限制；随附的 map preset 都不设置。账本从已接受事件折叠——模型步骤、序列化空间 meta 字节（含大体积 map-change 副本）、准入快照字节、消费要素——并位于 plan 之外：`planRevision` 更新、重试或恢复永远不能重置它，取消不退还任何预算。`decision_update` 在组合记录前运行 preflight，并以 `BUDGET_EXHAUSTED` 拒绝；同一 gap id 的重复重开超过 `maxGapRetries` 时同样拒绝。Provider 成本只作为估算，不是限制。

## `decision_update` 工具

由 `map-tools` 拥有（与每个模型面 handler 一样），把领域检查委托给本包。输入引用 `goal_revision`、`expected_plan_revision` 与有界更新；拒绝携带稳定码（`GOAL_REVISION_STALE`、`PLAN_REVISION_CONFLICT`、`UNKNOWN_EVIDENCE_REF`、`BUDGET_EXHAUSTED`）。四个 `type:'json'` 参数（`methods`、`steps`、`gaps`、`evidence_refs`）接受已解析值或 JSON 字符串；畸形字符串是点名参数的 `INVALID_ARGUMENT`，解码后的值仍须通过既有 shape 检查。固定的 75 名空间工具集构成完整目录；统一身份表、MCP provider 注册与模型 assemble 全部对照它交叉核对。

## 测试

`pnpm --filter @map-harness/spatial-context run test` 验证真实 Session 的模型请求与提交记录、目录撤权审计、重载与恢复，以及已构建入口的增量扫描量。`node map/spatial-context/tests/admission.perf.mjs [built-directory]` 在子进程中运行合成场景，输出毫秒样本、p50/p95、扫描与解析次数、GC 后堆内存、RSS 和进程峰值 RSS。计时从调用准入监听器到决定返回，涵盖旧版与当前版的同一生产入口。
