# 上游更新流程（deepseek-harness → map harness）

当前上游基线为 DeepSeek Harness 的 `dsh-v0.2.3-alpha.4`，提交 `da0d9842537f4ce472691d53ad9467eaa5a0b0a8`。同步前用 `git ls-remote --symref https://github.com/deepseek-ai/deepseek-harness.git HEAD` 解析默认分支和提交，不假设分支名为 `main`。

本仓库的上游文件区（`packages/`、`apps/`、`vendor/`、`scripts/`、`docs/`、`snapshots/`、`native/`、`python/`、`benchmarks/`、`website/`、`.agents/`、`.github/`、根级上游配置）保持 deepseek-harness 原样；本仓库自有层全部在 `map/`。兼容性补丁位于 `packages/client/tsdown.client.ts`：上游 `0.2.0-rc.2` 的 CSS virtual id 在安装 `@tsdown/css` 后可能重新附加 `?inline`，补丁在读取前剥离该 query，并保留 inline 默认导出。上游更新时按本流程执行，并重新验证各项补丁是否仍需要；资源生命周期修复、前置要求说明、`scripts/` 自有修改与根级门面文件见下文白名单。

`apps/web/tests/voice-input.e2e.ts` 在 macOS headless Chromium 上跳过 fake microphone 场景，因为该宿主不会完成 `getUserMedia`；Linux CI 继续执行完整回放。此平台门控是登记补丁，不是通用测试豁免。

Map 层有一个根级安装策略例外：`pnpm-workspace.yaml` 的 `allowBuilds` 拒绝 `@vaadin/vaadin-usage-statistics`，因为它由 `@arcgis/core` 间接引入，地图渲染不需要其 telemetry postinstall。该策略不得放行脚本，只能保持显式拒绝。

## 零冲突检查（导入前后各跑一次）

上游文件区的允许差异是 `pnpm-workspace.yaml` 末尾追加的 `map/*` 三行注释 + glob、`packages/client/tsdown.client.ts` 的 CSS virtual-id 兼容补丁、`scripts/` 自有修改（`scripts/translation-pairing.ts` 的根级配对白名单、`scripts/gen-third-party-notices.ts` 的许可模板及其 spec 断言，含上游 MIT 全文保存节；`verify-dsh-package-licenses` 双文件与 `no-unknown-casts.baseline.json`——PolyForm 分家策略与 map 层存量 cast 基线属本仓库；`verify-repository-references.ts` 与 `verify-concrete-terms.ts` 的排除前缀加私有任务包目录与 `map/`——私有任务包与自有层不是被巡查的上游维护面；`client-build-environment.ts` 的 `repositoryVersion` 尊重显式 `DSH_CLIENT_VERSION`（map 产品版本注入，见下方补丁表）——`rescope-vendor.ts` 的 GENERIC_SKIPS 增补 inspect 事件名、`cordis.patch.yml` 和 `loader-smoke.spec.mjs` 产品数据豁免），以及下方「需重放的上游补丁」登记的文件与根级自有门面文件。检查命令：

```sh
# 登记文件之外不能出现上游差异；登记文件内部仍须逐块审阅
git diff --name-only <upstream-base-commit> -- ':!map' ':!.spec' ':!.gitignore' ':!pnpm-workspace.yaml' ':!pnpm-lock.yaml' ':!README.md' ':!README.zh.md' ':!README.i18n.yaml' ':!README.upstream.md' ':!README.upstream.zh.md' ':!packages/client/tsdown.client.ts' ':!scripts/client-bundle-css.spec.ts' ':!packages/experimental/inspector/scripts/devtools/vite.ts' ':!packages/experimental/inspector/tests/devtools-build.e2e.ts' ':!Makefile' ':!CONTRIBUTING.md' ':!CONTRIBUTING.zh.md' ':!CONTRIBUTING.i18n.yaml' ':!CODE_OF_CONDUCT.md' ':!CODE_OF_CONDUCT.zh.md' ':!CODE_OF_CONDUCT.i18n.yaml' ':!SECURITY.md' ':!SECURITY.zh.md' ':!SECURITY.i18n.yaml' ':!SAFETY.md' ':!SAFETY.zh.md' ':!SAFETY.i18n.yaml' ':!LICENSE' ':!THIRD_PARTY_NOTICES.md' ':!package.json' ':!scripts/translation-pairing.ts' ':!scripts/gen-third-party-notices.ts' ':!scripts/gen-third-party-notices.spec.ts' ':!scripts/verify-dsh-package-licenses.ts' ':!scripts/verify-dsh-package-licenses.spec.ts' ':!scripts/no-unknown-casts.baseline.json' ':!scripts/verify-repository-references.ts' ':!scripts/verify-concrete-terms.ts' ':!scripts/rescope-vendor.ts' ':!scripts/client-build-environment.ts' ':!AGENTS.md' ':!scripts/doc-budgets.manifest.json' ':!scripts/gen-replay-override.mjs' ':!packages/test-support/session-snapshot/src/normalize.ts' ':!packages/test-support/session-snapshot/tests/normalize.spec.ts' ':!snapshots/session/map-layer-workbench' ':!snapshots/session/ptc-python-turn/cordis.yml' ':!snapshots/session/ptc-python-turn/cordis.snapshot.yml' ':!docs/development.md' ':!docs/development.zh.md' ':!docs/development.i18n.yaml' ':!packages/test-support/session-snapshot/src/manifest.ts' ':!packages/test-support/session-snapshot/tests/manifest.spec.ts' ':!scripts/session-snapshot-corpus-policy.ts' ':!scripts/session-snapshot-corpus-policy.spec.ts' ':!snapshots/AGENTS.md' ':!packages/test-support/session-snapshot/src/identity.ts' ':!packages/test-support/session-snapshot/tests/identity.spec.ts' ':!packages/test-support/session-snapshot/README.md' ':!packages/test-support/session-snapshot/README.zh.md' ':!packages/test-support/session-snapshot/README.i18n.yaml' ':!snapshots/session/map-analyst-turn' ':!snapshots/session/map-facility-decision' ':!snapshots/session/map-lbs-denied' ':!snapshots/session/map-data-resourcing' ':!snapshots/session/map-visualization-routing' ':!snapshots/session/map-layer-styles' ':!docs/upgrade-guide/v0.2.0-rc.2/map-lbs-protocol' ':!docs/upgrade-guide/v0.2.0-rc.2/map-layer-presentation' ':!docs/upgrade-guide/v0.2.2-rc.3/map-standalone-home' ':!docs/upgrade-guide/v0.2.2-rc.3/map-compact-tool-surface' ':!docs/upgrade-guide/v0.2.2-rc.3/map-remove-unused-transport-stream' ':!packages/api/session-controller/src/client/index.ts' ':!packages/api/session-controller/tests/client-apply.client.spec.ts' ':!packages/api/session-controller/README.md' ':!packages/api/session-controller/README.zh.md' ':!packages/api/session-controller/README.i18n.yaml' ':!packages/client/connection/src/client/index.ts' ':!packages/client/connection/tests/client-apply.client.spec.ts' ':!packages/client/connection/README.md' ':!packages/client/connection/README.zh.md' ':!packages/client/connection/README.i18n.yaml' ':!docs/upgrade-guide/v0.2.1-rc.2/map-implicit-viewport-context' ':!packages/client/ui-directory-picker-browse/src/client/DirectoryBrowser.tsx' ':!packages/client/ui-directory-picker-browse/tests/directory-browser.client.spec.tsx' ':!packages/client/ui-model-selection/src/client/ModelSelect.tsx' ':!packages/client/ui-model-selection/tests/model-select.client.spec.tsx' ':!packages/client/ui-settings-general/src/client/SettingsRoot.module.css' ':!packages/client/ui-workspace/src/client/rows/WorkspaceBrowser.tsx' ':!packages/client/ui-workspace/src/client/session-actions/RenameSession.tsx' ':!packages/client/ui-workspace/tests/session-actions.client.spec.tsx' ':!packages/client/ui-workspace/tests/workspace-browser.client.spec.tsx' ':!scripts/client-build-environment.client.spec.ts' ':!scripts/verify-repository-references.spec.ts' ':!packages/boot/plugin-market/tests/repository-cache.spec.ts' ':!packages/subagent/subagent-claude-code/tests/real-product.spec.ts' ':!packages/client/ui-conversation/src/client/locales.ts' ':!packages/client/ui-conversation/src/client/skeleton/EmptyHero.tsx' ':!packages/client/ui-conversation/tests/skeleton.client.spec.tsx' ':!apps/web/tests/startup-auto-selection.e2e.ts' ':!apps/web/tests/session-replay-reload.e2e.ts' ':!apps/web/tests/lifecycle-chrome.e2e.ts' ':!apps/web/tests/hmr-live.e2e.ts' ':!apps/web/tests/connection-recovery.e2e.ts' ':!apps/web/tests/goal-command-presentation.e2e.ts' ':!apps/web/tests/details-session-lifecycle.e2e.ts' ':!packages/client/ui-sidebar/src/client/SidebarRoot.module.css' ':!packages/client/ui-sidebar/tests/sidebar-styles.client.spec.ts' ':!scripts/session-fixture-layout.ts' ':!packages/experimental/liveshare/tests/owner-credential-horizon.host.spec.ts' ':!packages/client/ui-layout/src/client/AppFrame.module.css' ':!packages/client/ui-layout/src/client/AppFrame.tsx' ':!packages/client/ui-layout/src/client/columns.ts' ':!packages/client/ui-layout/src/client/stores.ts' ':!packages/client/ui-layout/tests/app-frame.client.spec.tsx' ':!packages/client/ui-layout/tests/layout-store.client.spec.ts' ':!packages/client/ui-layout/README.md' ':!packages/client/ui-layout/README.zh.md' ':!packages/client/ui-layout/README.i18n.yaml' ':!packages/client/locale/src/locales/de.ts' ':!packages/client/locale/src/locales/en.ts' ':!packages/client/locale/src/locales/es.ts' ':!packages/client/locale/src/locales/fr.ts' ':!packages/client/locale/src/locales/ja.ts' ':!packages/client/locale/src/locales/pt.ts' ':!packages/client/locale/src/locales/ru.ts' ':!packages/client/locale/src/locales/zh.ts' ':!packages/client/ui-sidebar-right/src/client/shell/SidebarRight.module.css' ':!packages/client/ui-sidebar-right/src/client/shell/SidebarRight.tsx' ':!packages/client/ui-sidebar-right/src/client/tab-registry.ts' ':!packages/client/ui-sidebar-right/tests/seat.client.spec.tsx' ':!packages/client/ui-sidebar-right/README.md' ':!packages/client/ui-sidebar-right/README.zh.md' ':!packages/client/ui-sidebar-right/README.i18n.yaml' ':!packages/ssh/ssh/tests/helper-processes.spec.ts' ':!apps/web/index.html' ':!packages/client/web/src/base.css' ':!packages/client/ui-layout/tests/columns.client.spec.ts' ':!packages/client/ui-chat/src/client/chat/ChatView.module.css' ':!packages/client/ui-chat/src/client/chat/StatsPills.module.css' ':!packages/client/ui-chat/src/client/chat/StatsPills.tsx' ':!packages/client/ui-chat/src/client/chat/TurnProcessNodeView.module.css' ':!packages/client/ui-chat/tests/chat-stats.client.spec.tsx' ':!packages/client/ui-chat/README.md' ':!packages/client/ui-chat/README.zh.md' ':!packages/client/ui-chat/README.i18n.yaml' ':!packages/client/ui-conversation/src/client/skeleton/ConversationRoot.module.css' ':!packages/client/ui-conversation/src/client/skeleton/InputBar.module.css' ':!packages/client/ui-conversation/README.md' ':!packages/client/ui-conversation/README.zh.md' ':!packages/client/ui-conversation/README.i18n.yaml' ':!packages/client/ui-layout/tests/service.client.spec.ts' ':!packages/client/ui-workspace/tests/workspaces-service.client.spec.ts'
```

`pnpm-lock.yaml` 以导入的上游 lockfile 为真源。上游 package manifest 若改变 workspace range、增加 importer 或调整 patched dependency，direct specifier 可以随上游同步；map 侧只能重新注入 `map/*` workspace/importer 所需条目，不得手工制造与上游 manifest 不一致的版本。根级自有门面文件集：`README.md`/`README.zh.md` 及其 i18n 记录、`README.upstream` 双语（上游 README 的仓内副本，License 节链接重指 THIRD_PARTY_NOTICES.md 保存节）、`CONTRIBUTING`（双语+i18n）、`CODE_OF_CONDUCT`（双语+i18n）、`SECURITY`（三件套）、`SAFETY`（三件套，产品名与许可指针行与上游分叉）、`LICENSE`（地图自有代码运行使用许可，二开与再分发须书面授权；上游 MIT 全文保存于 THIRD_PARTY_NOTICES.md）、`THIRD_PARTY_NOTICES.md`（生成物，导入后重新执行 `pnpm run gen-third-party-notices`）、根 `package.json`（门面字段 description/license/version 自有，version 语义=上游基线号，产品版本见 `map/release/version.json`；direct specifier 随上游手工同步）。导入时不随上游覆盖上述文件。

`snapshots/session/map-analyst-turn/`、`snapshots/session/map-facility-decision/`、`snapshots/session/map-lbs-denied/`、`snapshots/session/map-data-resourcing/`、`snapshots/session/map-visualization-routing/`、`snapshots/session/map-layer-styles/` 与 `snapshots/session/map-layer-workbench/` 是 map 自有 Session 场景，使用上游快照运行器；导入时保留这些目录。已提交 JSONL 代际不可覆盖，写入器升级只新增 successor。回放配置的插件名必须与新 base 行相同，避免真实 adapter 与 replay adapter 同时注册。

`docs/upgrade-guide/v0.2.0-rc.2/map-lbs-protocol/` 是 map 自有升级说明，使用上游规定的三文件格式并保留在导入白名单中；它描述LBS坐标、网络身份和授权错误变化。`docs/upgrade-guide/v0.2.0-rc.2/map-layer-presentation/` 同为 map 自有升级说明，描述图层呈现词汇（meta v5）与影像图层。`docs/upgrade-guide/v0.2.2-rc.3/map-standalone-home/` 描述 Map 独立数据根：不再消费 `DSH_HOME`，旧 `~/.dsh` 只经显式导入迁移。`docs/upgrade-guide/v0.2.2-rc.3/map-compact-tool-surface/` 描述默认 `toolSurface: 'compact'`（21 个核心工具 + `spatial_tool_search`/`spatial_tool_call`）以及 `toolSurface: 'full'` 兼容配置。`docs/upgrade-guide/v0.2.2-rc.3/map-remove-unused-transport-stream/` 记录移除未消费的 `stream-providers` 与 `mcp-transport` 插件行。

## 需重放的上游补丁

白名单允许的是以下改动，不是文件内任意差异。导入前保存相对上游基线的局部补丁；导入新版文件后逐块重放，禁止用旧文件整体覆盖新版。源码、回归测试和双语配对记录一起维护。

| 文件 | 保留内容 | 验证与退休条件 |
| --- | --- | --- |
| `packages/boot/plugin-market/tests/repository-cache.spec.ts` | 用 `unlinkSync` 删除 fixture 的断链 symlink，保留缓存计数和 LRU 断言；不改生产清理逻辑 | 原 15 项通过；上游采用等价的链接清理后退休 |
| `packages/subagent/subagent-claude-code/tests/real-product.spec.ts` | 本地 Messages fixture 设置 `CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST=1`，使测试提供的假 key 与 loopback 路由不被机器级 provider 设置覆盖；生产 provider 不变 | 原 8 项通过，包括请求头、settings model、权限、取消和子进程退出；上游具备同等 fixture 隔离后退休 |
| `packages/test-support/session-snapshot/src/manifest.ts`、`tests/manifest.spec.ts`、该包 README 双语及配对、`scripts/session-snapshot-corpus-policy.ts` 及 spec、`snapshots/AGENTS.md` | `behavior-baseline` 固定当前格式的原始录制，当前输出独立写入 writer oracle；不占当前格式的历史角色预算，也不冒充迁移覆盖 | manifest/policy 正反例及三个 map owner refresh/replay，原始 generations 无 diff；上游等价支持不可变行为基线后退休 |
| `packages/client/connection/src/client/index.ts`、`tests/client-apply.client.spec.ts`、该包 README 双语及配对 | 回环及页面自有 Host 不因 navigator.onLine=false 暂停连接；streamBaseUrl 决定网络依赖分类，安全权限不变 | Connection 三条 focused suites 与 offline-hint 地图浏览器回归；上游等价覆盖本机启动/恢复及远程离线暂停后退休 |
| `packages/api/session-controller/src/client/index.ts`、`tests/client-apply.client.spec.ts`、该包 README 双语及配对 | 每个 Host generation 创建独立 control consumer，释放旧流并阻止迟到 baseline；已终止的消费者不能复用 | client-apply/transport 测试及地图服务重启浏览器回归；上游等价实现通过终止流后重连及延迟卸载测试后退休 |
| 根 `package.json` 的 `start:web`、`Makefile` 的 `make web` 说明行 | `start:web` 在同一进程经 `map/bin/source-preload.mjs` 完成实例准入与 profile 准备后启动 `apps/cli/src/bin.ts --profile map-web`（不再依赖前一个 `--prepare` 进程传递环境）；`verify-application-entrypoints` 的 dsh-direct 规则不变 | `pnpm run verify-application-entrypoints` 与 `pnpm run start:web -- --no-open` 输出 `map-harness web:` URL（默认 `127.0.0.1:6425`）；上游提供档案参数化的 start 入口后退休 |
| `scripts/dev-web.ts`、`scripts/dev-web.spec.ts` | 通用 dev runner 支持显式 `--profile` 与 `--preload` 参数；Map 入口经实例 prelude 固定 Map 数据根并传 `--profile map-web`，上游默认仍为 `web`；watcher 与 service child 同 checkout | `pnpm exec vitest run scripts/dev-web.spec.ts` 与 `pnpm run dev:web` 冒烟；上游提供等价的 profile/preload 参数后退休 |
| `packages/client/store/src/browser-storage.ts`、`src/contract.ts`、`src/index.ts`、`tests/browser-storage-scope.client.spec.ts`、`tsconfig.json`、README 双语及配对 | 通用浏览器 storage provider/adapter：可配置 `namespace` 前缀覆盖读取、写入、删除、枚举和同源 storage event；空 namespace 保持 stock key 与行为不变；`StoreHandle.create`/snapshot store 显式接收 adapter，不 monkeypatch `window.localStorage` | store browser-storage scope 测试与 Map 浏览器草稿/侧栏/快捷键恢复回归；上游提供等价 storage scope 后退休 |
| `packages/host/authentication-token/src/browser-auth.ts`、`src/index.ts`、README 双语及配对；`packages/client/connection/src/index.ts`、`src/client/index.ts`、`tests/node-half.host.spec.ts`、`tests/client-apply.client.spec.ts`、`tests/browser-storage-loader.host.spec.ts`、`package.json`、`tsconfig.client.json`、README 双语及配对 | Cookie 名与签名 audience 可选 namespace（rc.3 起由 authentication-token 拥有，启动行标签随 namespace 为 `map-harness web`）；connection 行把 storage namespace 作为页面全局注入并提供 adapter；未配置时保持既有 authority 摘要格式与 stock 行为 | authentication-token、connection browser-storage-loader/node-half 套件；上游等价后退休 |
| `packages/client/ui-renderer/src/client/index.ts`、`registry.ts`、`tests/registry.client.spec.ts`、`tests/ui-renderer.client.spec.tsx`、`tests/browser-storage-scope.client.spec.tsx`、`package.json`、`tsconfig.json`、README 双语及配对 | renderer 将同一 storage adapter 显式传给 `StoreHandle.create` 与 snapshot store；手写草稿/侧栏/快捷键/时区读写消费 adapter | ui-renderer registry/client 套件；上游等价后退休 |
| `packages/client/ui-conversation/src/client/apply.ts`、`contract/slots.ts`、`input/hub.ts`、`skeleton/ConversationWidthControls.tsx`、`content-width.ts`、`stores.ts`、`tests/draft-hub.client.spec.ts`、`tests/skeleton.client.spec.tsx`、`tests/browser-storage-scope.client.spec.ts`、README 双语及配对 | 草稿 hub、内容宽度与 skeleton 持久化经实例 adapter，按 namespace 隔离且空值保持 stock | ui-conversation draft/skeleton/scope 套件；上游等价后退休 |
| `packages/client/shortcuts/src/client/index.ts`、`storage.ts`、`tests/browser-storage-scope.client.spec.ts`、README 双语及配对；`packages/client/ui-sidebar-right/src/client/index.ts`、`persistence.ts`、`service.ts`、`stores.ts`、`tab-inventory.ts`、`tests/browser-storage-scope.client.spec.ts`、README 双语及配对；`packages/client/ui-schedule/src/client/index.ts`、`TaskDetail.tsx`、`TaskEditorFields.tsx`、`RuleSelectRow.tsx`、`recent-time-zones.ts`、`task-tab-bindings.ts`、`tests/browser-storage-scope.client.spec.ts`；`ui-trajectory`、`ui-open-in-app`、`ui-plugin-manager`、`ui-workspace`、`ui-sidebar-files`、`ui-sidebar-browser`、`ui-user-questions` 对应 src/tests/README 双语及配对 | 已启用的手写 localStorage 持久化消费者（快捷键、侧栏布局、时区、任务页、轨迹折叠、打开方式、插件管理器、工作区标签）统一改经实例 adapter；空 namespace 时与原 key 完全一致 | 各包 `tests/browser-storage-scope.client.spec.ts` 与既有行为套件；上游等价后退休 |
| `packages/client/ui-goal/tsconfig.json`、`ui-jobs/tsconfig.json`、`ui-subagent/tsconfig.json`、`ui-tool/tsconfig.json`、`ui-renderer/tsconfig.json`、`ui-schedule/tsconfig.json`、`packages/client/connection/tsconfig.client.json`、`packages/experimental/client-ui-claude-code-mods/tsconfig.json` | tsconfig.base.json 把 `@deepseek-ai/dsh-client-store` 映射到 src，新增的 `browser-storage.ts` 因此进入每个 import 方的 program；这些 client-face 程序追加 store 项目引用（`packages/client/*` 下为 `../store`，`packages/experimental/*` 下为 `../../client/store`） | `pnpm run build:artifacts` 的 client compiler；上游把 store 改为仅经 lib/types 解析后退休 |
| `packages/test-support/client-runtime/tests/assembly-modules.client.spec.ts` | 组合夹具加载真实 Connection row 与新 browserStorage provider，验证真实装配而非 renderer 缺 provider 的降级 | assembly modules client 套件；上游等价后退休 |
| `packages/client/tsdown.client.ts`、`scripts/client-bundle-css.spec.ts` | CSS virtual-id 的 `?inline` 兼容处理；关闭含物理路径的生成注释，保留legal注释与source map | 真实CSS fixture与社区重建；上游等价处理且产物无本机路径时移除本地补丁 |
| `packages/experimental/inspector/scripts/devtools/vite.ts`、`tests/devtools-build.e2e.ts` | Inspector独立Vite构建也关闭含物理路径的生成注释，保留DevTools能力与许可证资源 | 离线实际构建检查全部JS/映射无checkout路径，且原源码不变、入口与许可证齐全；上游等价修复后退休 |
| `docs/development.md`、`docs/development.zh.md`、`docs/development.i18n.yaml` | ptc-python 的 CPython 3.10+ 主机前置要求 | 双语同步后重录配对；上游已写明同一要求时移除本地文字补丁，不覆盖新版其余内容 |
| `snapshots/session/ptc-python-turn/cordis.yml`、`cordis.snapshot.yml` | ptc-runtime-python 的 `pythonBin` 读 `PTC_PYTHON_BIN`，缺省 `python3` | 该场景回放在 python3 < 3.10 主机上通过；上游提供等价解释器配置后退休 |
| `packages/test-support/session-snapshot/src/normalize.ts`、`tests/normalize.spec.ts` | map 会话的归一化扩展（与 identity.ts 同批） | 与 identity 补丁同步退休 |
| 根 `AGENTS.md`、`scripts/doc-budgets.manifest.json` | 「Project-specific engineering facts」节及对应字数上限 | 文本迁入 map 文档后退休 |
| `scripts/gen-replay-override.mjs` | map 会话 `replay.override.json` 的 `{{fromRequest:...}}` 重生成脚本（自有新增文件） | 重录 map 场景后运行并回放通过；上游提供等价绑定后退休 |
| `packages/test-support/session-snapshot/src/identity.ts`、`tests/identity.spec.ts`、该包 README 双语及配对 | map 工具 JSON 的读取点/产物/run 身份（含 `data_import`/`data_export` 的资源/制品 ref 归一化与 `layer_set_state`/`layer_set_style` 的结果归一化）与 spatial-context 来源限定的时钟 token；不归一化业务指标 | identity 正负样本与两个 map 会话回放；上游提供等价的来源限定支持且这些回放通过后退休 |
| `scripts/client-build-environment.ts`、`scripts/client-build-environment.client.spec.ts` | `repositoryVersion` 增加可选 `environment` 参数：显式 `DSH_CLIENT_VERSION` 优先（语义化校验、非法值报错），缺省回落根 manifest；`repositoryClientBuildEnvironment` 与 `officialClientBuildEnvironment` 透传。根 `package.json` version 语义是上游基线号，产品版本线由 `map/release/version.json` 经 `map/bin/build-web.mjs` 注入 | `pnpm exec vitest run scripts/client-build-environment.client.spec.ts scripts/dev-web.spec.ts` 与社区重建后构建记录版本断言；上游提供等价的显式版本覆盖后退休 |
| `packages/client/ui-conversation/src/client/locales.ts`、`src/client/skeleton/EmptyHero.tsx`、`tests/skeleton.client.spec.tsx`、`apps/web/tests/{startup-auto-selection,session-replay-reload,lifecycle-chrome,hmr-live,connection-recovery,goal-command-presentation,details-session-lifecycle}.e2e.ts` | Map Harness 品牌文案重放补丁：全 locale 的 `hero.headline` 为 Map Harness；`heroEditionBadge` 让主视觉徽章读取 `DSH_CLIENT_MAP_ORG_NAME`（私有构建显示单位名，缺省回退 locale 预览版）；对应断言与 HMR needle 同步 | skeleton 单测、i18n 门禁与受影响 web e2e 回放通过；上游提供等价的品牌文案/徽章槽位后退休 |
| `packages/client/ui-sidebar/src/client/SidebarRoot.module.css`、`tests/sidebar-styles.client.spec.ts` | 品牌行高度修复：`.brandIdentity`/`.brandName` 的固定 `height: 24px` 改为 `min-height: 24px`，允许 map 品牌名两行栈（标题 + 版本行，39px）撑高容器；`.brand` 的 overflow:hidden 盒子随内容增高，消除标题顶部与单位行底部的裁剪。单行回退（line-height 24px）几何不变 | ui-sidebar 样式测试通过；真实浏览器量测两行栈完整落在 logoRow 内；上游品牌插槽原生支持多行占用后退休 |
| `apps/web/tests/voice-input.e2e.ts` | macOS headless Chromium 对 fake microphone 的 `getUserMedia` 永不完成，令语音设置流程无法进入电平预览；仅跳过 Darwin，Linux CI 保持完整 fake-device 回放 | Linux `voice-input` 回放通过；上游提供跨平台 fake-audio fixture 或 Darwin headless 支持后退休 |
| `scripts/session-fixture-layout.ts` | `discoverJsonlFiles()` 排除 `.spec/` 本地归档证据路径，避免冻结历史归档触发规范化断言失败 | `pnpm exec vitest run scripts/session-fixture-layout.spec.ts` 29/29 通过；上游排除非产物归档路径后退休 |
| `packages/experimental/liveshare/tests/owner-credential-horizon.host.spec.ts` | 将过期硬编码日期 `2026-10-15T00:00:00.000Z` 改为基于 `Date.now() ± 30d` 的相对时间界限，避免随日历推进失效 | `pnpm exec vitest run packages/experimental/liveshare/tests/owner-credential-horizon.host.spec.ts` 5/5 通过；上游改用相对时钟或固定测试时钟后退休 |
| `packages/ssh/ssh/tests/helper-processes.spec.ts` | 将超长 socket 根路径由单段 140 字符改为两段嵌套 `${root}/${'x'.repeat(140)}/${'y'.repeat(140)}`，同时超过 macOS `SOCK_MAXADDRLEN` 与 Linux 限制 | `pnpm exec vitest run packages/ssh/ssh/tests/helper-processes.spec.ts` 19/19 通过；上游采用跨平台长度路径后退休 |
| `apps/web/index.html`、`packages/client/web/src/base.css`；`packages/client/ui-layout/src/client/{AppFrame.module.css,AppFrame.tsx,columns.ts,stores.ts}`、`tests/{app-frame.client.spec.tsx,columns.client.spec.ts,layout-store.client.spec.ts,service.client.spec.ts}`、`packages/client/ui-workspace/tests/workspaces-service.client.spec.ts`、README 双语及配对；`packages/client/locale/src/locales/*.ts`；`packages/client/ui-sidebar-right/src/client/shell/{SidebarRight.module.css,SidebarRight.tsx}`、`tab-registry.ts`、`tests/seat.client.spec.tsx`、README 双语及配对；`packages/client/ui-chat/src/client/chat/{ChatView.module.css,StatsPills.module.css,StatsPills.tsx,TurnProcessNodeView.module.css}`、`tests/chat-stats.client.spec.tsx`、README 双语及配对；`packages/client/ui-conversation/src/client/skeleton/{ConversationRoot.module.css,InputBar.module.css}`、README 双语及配对 | 窄 Web 移动端全屏底图 + 三态底部抽屉：`100dvh`/`viewport-fit=cover`、`narrowLayout: 'stacked'`（地图）全屏 L0 铺底、L3 对话抽屉支持 `16/48/88dvh` 吸附与 `--sheet-height`/`visualViewport` 联动、隐藏堆叠 dockkit 标签条；`< 768px` 抑制 `ActivityPill`、`UsagePill` 展示无截断 `[data-mobile-telemetry-pill]` 与紧凑输入/状态行；普通 tab 保持自动全屏 | `ui-layout`、`ui-sidebar-right`、`ui-chat` 单测与 P3 375/390/412px 真实浏览器验证；上游原生支持移动端底部抽屉架构后退休 |

`scripts/verify-dsh-package-licenses.ts` 的 package name 类型收窄随既有脚本分叉保留；`scripts/rescope-vendor.ts` 的产品数据跳过随既有 GENERIC_SKIPS 分叉保留。同步这两个脚本时同时审阅既有差异，不能只保留最新修复。上游吸收任一补丁后，在同一更新提交中删除对应白名单项；仍有其他自有改动的文件继续登记。

## 导入和解记录（2026-10-04）

10-02 导入（基线 2599fdcec2，上游 tag `dsh-v0.2.0-rc.2` = 639ed015）因未锚定的 rsync 排除项漏掉全部包级英文 `README.md`，且无 `--delete` 使部分文件滞留旧版。2026-10-04 按全树对账（git ls-files vs tag tarball）分两轮和解，终态：**自有白名单之外与 tag 逐字节一致，dropped 为零**。

第一轮（opensource-prep 核查轮）：恢复 32 个漏带的包级 `README.md` 与 `packages/settings/settings/README.md` 滞留内容（该 README 载有「No invariant companion is published」理由句，`verify-package-invariants` 依赖它）。

第二轮（import-drift 修复轮）：
- **恢复 207 个滞留文件到 tag 原文**：其余 179 个包级 EN README、`apps/` 7 个（含 `apps/cli/README.i18n.yaml`）、`docs/` 4 个、`native/` 1 个、`python/sdk-runtime` 1 个、`.github/` 1 个、`vendor/` 5 个 vendor README——10-02 导入曾把 vendor/README.md preamble 换成 master 措辞并追加记录 22，与 tag 版 `rescope-vendor` 脚本的 exact edit 不再吻合，以及 `.agents/notes/` 的 README 与 8 个 i18n/确认记录（EN 与记录刷回 tag 后与 zh 侧天然一致）。
- **补跟踪 5 个 snapshots fixture**：3 个 `.dsh/skills/**/SKILL.md`（根 `.gitignore` 未锚定的 `.dsh/` 误伤）、`app.local`（fixture 自带 `*.local` 规则，上游以 force-add 跟踪）、CJK 文件名 `说明.txt`；根 `.gitignore` 相应锚定 `/.dsh/`、`/.mapharness/`，补 `.dsh-build/` 与上游防护条目（`.p12`、`.env` 变体、`.storages/`、`.sessions/`）。
- **三个门禁脚本自有分叉**（登记于零冲突白名单）：`verify-repository-references.ts`、`verify-concrete-terms.ts` 排除前缀加私有任务包目录与 `map/`；`rescope-vendor.ts` 的 GENERIC_SKIPS 增补 inspect 事件名豁免。

零冲突检查若以 2599fdcec2 为基线，会列出和解文件集与上述三个脚本；其内容等于上游 tag 原文或已登记的自有分叉，属本记录覆盖的和解类差异，下次全量导入后按新基线自然收敛。

## 导入记录（2026-10-21，0.2.1-rc.2）

本轮不用 rsync：以 tag 树 `git checkout <tag> -- .` 为底、按上游 diff 删除已移除文件，再用 `git apply --3way` 重放 `<旧基线>..HEAD` 的非 map 补丁，上游删除与新增天然对齐。上游 634d7e96dc 以 `await using` 关闭 pnpm 日志句柄，plugin-manager 补丁退休。上游断裂点：`session-persistence-jsonl` 改为模块插件（无 default export，消费方用 `import * as`）；`presentationMeta` 对 nested 调用同样计算；runtime context 新增 working-directory 段，map 会话快照随之 refresh。

## 导入记录（2026-10-27，0.2.1-rc.3）

从 `687f282e86` 同步到 `22ddee3792402c3e70ec5f86a63c3e3e895a2f60`，导入 19,176 个上游跟踪文件并处理 52 个删除路径。基于实际差异重放 54 个既有修改文件，保留其余本地新增文件和门面；包级 README、依赖 importer、补丁文件及删除路径均参与对账。

- Node 最低版本为 24.9.0：安装器、启动器提示、双语 README 与 LLM 安装引导采用同一要求；上游迁移说明见 [Node 24](../docs/upgrade-guide/v0.2.1-rc.2/node-24/guide.zh.md)。
- 工具执行由显式 executor 插件提供：map-web 与 map 会话配置启用 native、禁用 PTC，并继续禁用 PTC preset；不向 `tools` 注册行传入已移除的 `mode`。
- 投影注册返回异步 typed handle：地图、目录、可达性与决策帧在发布消费服务前等待注册；读取经所有者服务，不依赖已移除的 `SessionProjectionStateMap`。
- CSS 兼容补丁与上游资源 URL 重写合并：保留虚拟模块 query 处理，inline CSS 导出使用上游 `stylesheetSource`，避免丢失字体和图片 URL。
- `micromark-util-types` 的旧统一覆盖退休：上游锁文件已统一到 2.0.2；锁文件以新上游为底，仅注入旧 map importer 与缺失的 map 依赖条目，使用 frozen install 验证。
- 后续 UI 修复继续保留：目录选择、模型选择、设置缩放、工作区标签与重命名。这些文件和对应回归也属于允许的本地差异，不因旧清单未列出而覆盖。

## 导入记录（2026-11-14，0.2.2-rc.3）

从 `22ddee3792402c3e70ec5f86a63c3e3e895a2f60` 同步到 `39163dd30f703a79079e2d2446545cff3c453738`。两侧无共同 git 祖先，按新上游整树导入并以旧树/工作树逐文件三方重放 8,512 个变更路径、448 个删除路径；不执行普通 merge，历史 Session JSONL 代际保持不变。

- Node 最低版本仍为 `24.9.0`；依赖按重新计算的锁文件冻结安装。导入后的本地合并保留 Map 的 LBS keyring、地图控件、会话状态恢复与 PolyForm Noncommercial 许可。
- Session 格式升到 v4；所有已提交 map 场景保留原代际，回放通过新 reader，没有覆盖或伪造 successor。
- 客户端静态模块 manifest 改由 `CompiledClientStyle`/`meta.stylesheets` 承载，Map 的静态测试入口改为 Vite alias 到 `ui-primitives` 源码并安装真实组件样式，不再依赖构建后的 `__$dsh_client_module_manifest` 私有细节。
- Root 产品版本仍由 `map/release/version.json`（`0.1.15`）注入，根 manifest 版本只表示上游基线 `0.2.2-rc.3`；`build:web-artifacts` 与 `start:web` 的 map 门面继续保留。
- 上游移除 `ctx.root` 后，Map MCP 的 Context 读取改为 `ctx.get(...) ?? ctx[Context.root].get(...)`；`map_set_imagery` 同步进入 spatial-context 的帧工具名表。
- Web 工作台界面已在同步前由本仓库提交移除，组合验收操作统一地图卡的三个折叠分区；底层 `spatial-viz` 分类、渲染回执与像素验证仍保留。
- 导入期间新增的 `map-user-state` 录制与其余 Map Session 原件逐字节保留；仅凭当前写入器刷新预期输出。宿主在 `map_observe` 的认领和附件异步阶段重新校验已接纳的来源描述符，来源发生漂移时不发布观察记录。

## 导入记录（2026-12-11，0.2.3-alpha.4）

- 以 `39163dd30f703a79079e2d2446545cff3c453738` 为显式合并基点，对当前 Map 分支和新发布树做三方合并。Map 自有 Session JSONL 按原字节保留，回放使用单独的 writer 比较文件。
- `@deepseek-ai/dsh-session` 现在提供接口和事件类型，运行时由 `@deepseek-ai/dsh-session-store` 和 Session 数据提供者组成。Map 的增量用户消息扫描在接口和实现两侧同步维护。
- `tool-registry-native` 和 `tool-registry-ptc` 取代旧 executor 配置行。Map 挂载按会话过滤的工具注册表，执行仍经过上游按模型步骤固定入口的共享调度器。
- Web 连接继续注入 Map 浏览器存储命名空间。连接重试参数由上游同步配置提供，GIS 下载和移动端地图分屏补丁重放到新的客户端导出路径。
- Map 构建阶段仅在其包目录内按依赖顺序运行。上游 Web 测试对 Map 的类型依赖经过工作区全图会形成任务环。
- 社区构建允许 Shiki Log 语法高亮的精确 JS 产物路径。对应 source map 和其他日志路径仍属私有。
- 源码构建使用 Node.js 24.22.3 及以上的 24.x，或 26.13.1 及以上版本，并要求分发包包含 Node-API 头文件。Windows 打包使用上游应用运行时锁定的 24.22.3。

## 更新步骤

本轮同步使用“导入新版跟踪文件 + 按旧/新上游差异删除 + 三方重放已修改文件”的方式，不对运行目录执行递归删除。新增的本地文件、根级门面、map 自有场景与升级说明均单独保留；不要从重放清单遗漏后续新增的本地修复。

1. **准备**：确认工作树干净，记录当前上游基线 commit：
   ```sh
   git checkout main && git pull
   git checkout -b spec/YYYY-MM-DD_update-upstream-<version>
   ```
2. **导入新版本**：先保存「需重放的上游补丁」中的局部差异，再解压新版 deepseek-harness zip，覆盖上游文件区（**不覆盖** `map/`、私有任务包目录、`.gitignore`、`pnpm-workspace.yaml`、根级自有门面文件集——`README.md`/`README.zh.md`/`README.i18n.yaml`、`CONTRIBUTING.*`、`CODE_OF_CONDUCT.*`、`SECURITY.*`、`SAFETY.*`、`LICENSE`、`THIRD_PARTY_NOTICES.md`、`package.json`、`scripts/translation-pairing.ts`、`scripts/gen-third-party-notices.ts`）。排除项必须以 `/` 锚定在解压根：rsync 无斜杠模式按文件名递归匹配任意层级，10-02 导入即因未锚定的 `README.md` 漏掉全部包级英文 README：
   ```sh
   rsync -a --exclude '.git' <new-extract>/ ~/dev/map-harness/ \
     --exclude '/map' --exclude '/.spec' --exclude '/.gitignore' \
     --exclude '/snapshots/session/map-analyst-turn' --exclude '/snapshots/session/map-facility-decision' --exclude '/snapshots/session/map-lbs-denied' --exclude '/snapshots/session/map-data-resourcing' --exclude '/snapshots/session/map-visualization-routing' --exclude '/snapshots/session/map-layer-styles' --exclude '/snapshots/session/map-layer-workbench' \
     --exclude '/docs/upgrade-guide/v0.2.0-rc.2/map-lbs-protocol' --exclude '/docs/upgrade-guide/v0.2.0-rc.2/map-layer-presentation' \
     --exclude '/docs/upgrade-guide/v0.2.2-rc.3/map-standalone-home' --exclude '/docs/upgrade-guide/v0.2.2-rc.3/map-compact-tool-surface' --exclude '/docs/upgrade-guide/v0.2.2-rc.3/map-remove-unused-transport-stream' \
     --exclude '/README.md' --exclude '/README.zh.md' --exclude '/README.i18n.yaml' --exclude '/README.upstream.md' --exclude '/README.upstream.zh.md' \
     --exclude '/CONTRIBUTING.md' --exclude '/CONTRIBUTING.zh.md' --exclude '/CONTRIBUTING.i18n.yaml' \
     --exclude '/CODE_OF_CONDUCT.md' --exclude '/CODE_OF_CONDUCT.zh.md' --exclude '/CODE_OF_CONDUCT.i18n.yaml' \
     --exclude '/SECURITY.md' --exclude '/SECURITY.zh.md' --exclude '/SECURITY.i18n.yaml' \
     --exclude '/SAFETY.md' --exclude '/SAFETY.zh.md' --exclude '/SAFETY.i18n.yaml' \
     --exclude '/LICENSE' --exclude '/THIRD_PARTY_NOTICES.md' --exclude '/package.json' \
     --exclude '/scripts/translation-pairing.ts' --exclude '/scripts/gen-third-party-notices.ts' --exclude '/scripts/gen-third-party-notices.spec.ts' --exclude '/scripts/verify-dsh-package-licenses.ts' --exclude '/scripts/verify-dsh-package-licenses.spec.ts' --exclude '/scripts/no-unknown-casts.baseline.json' --exclude '/scripts/verify-repository-references.ts' --exclude '/scripts/verify-concrete-terms.ts' --exclude '/scripts/rescope-vendor.ts'
   # 恢复唯一允许的上游追加行
   git checkout -- pnpm-workspace.yaml   # 然后手工重加 map/* 三行，或用 git stash 保留
   ```
   更稳妥的做法：先 `git stash` 或把 `pnpm-workspace.yaml` 备份，rsync 后恢复。导入后重新执行 `pnpm install && pnpm run gen-third-party-notices` 再生成 THIRD_PARTY_NOTICES.md。
3. **完整性对账**：先在新版文件上逐块重放仍需保留的补丁，执行对应验证；上游已等价修复的项按表退休。rsync 不带 `--delete`（工作区含 `node_modules/`、构建产物，不能让上游树删它们），因此既会漏带也会滞留。导入后与上游 tag 逐字节对账（对 `git ls-files` 的每个上游文件与解压树比对，并列出解压树有而索引没有的文件）；两类清单为空（或全部落在自有白名单）才继续。10-02 导入的漏带与滞留正是缺这一步才存活到 2026-10-04（见下文和解记录）。
4. **零冲突检查**：跑上面的检查命令，确认除白名单文件外无 diff。
5. **重装依赖**：
   ```sh
   pnpm install
   ```
   lockfile diff 审阅：direct specifier 不变、只有传递依赖/metadata 漂移即接受。
6. **重建上游**：
   ```sh
   pnpm run build:lib && pnpm run build:web
   ```
7. **重建 map 层**：
   ```sh
   pnpm --filter @map-harness/client-ui-brand run build
   ```
8. **冒烟**：
   ```sh
   pnpm vitest run packages/core/tools packages/core/session
   MAPHARNESS_HOME=$(mktemp -d) node map/bin/map-harness.mjs --dump-config | grep -A2 map-client-ui-brand
   MAPHARNESS_HOME=$(mktemp -d) node map/bin/map-harness.mjs --profile map-web web --no-open &
   curl -s -o /dev/null -w '%{http-code}' http://127.0.0.1:6425   # 期望 200
   ```
9. **提交**：`feat: update upstream deepseek-harness to <version>`，归档进 spec 任务包。

## 断裂面与修复点

### 当前基线的已知限制

macOS + Node 25.2.1/libuv 1.51 下，上游原生文件监听在初始化或共享订阅重建期间可能漏掉外部文件创建，文件面板可能延迟刷新；直接读取和 stat 不受影响。旧、新基线的监听实现及 Chokidar 版本相同，本轮未修改该实现。全量回归曾出现对应超时，单独通过不能证明问题消失。若支持的发布环境再次出现持续不刷新，或上游提供相关修复，应单独修复并补确定性回归。

上游更新可能改变以下契约；map 层的对应物与修复方式：

| 上游契约 | map 层消费点 | 断裂症状 | 修复 |
|---|---|---|---|
| `sidebar.brand.mark`/`name` 插槽（`ui-sidebar`） | `map/client-ui-brand/src/client` | 品牌行不渲染/类型错误 | 对齐 props 契约 |
| `ui-brand-official` patch 行 id（`web-app` bundle） | `map/profiles/map-web/cordis.patch.yml` | 官方品牌回来（disable 未命中） | 更新 patch 的 id |
| `dsh.bundle.patch` / `dsh.profile.bundles` 字段 | `map/profiles/map-web/package.json`、wrapper | profile 启动报「declares no dsh.bundle」 | 对齐字段名 |
| closure-factory 浏览器产物契约（`window.__ModuleLoader__`） | `map/client-ui-brand/tsdown.config.ts` | 浏览器 roster 加载失败 | 对齐 banner/footer 格式 |
| `lib/types` 前置 tsc 产物路径 | map 包 build script | build 报缺文件 | 对齐 build 顺序 |
| `@tsdown/css` 重新附加 `?inline` | `packages/client/tsdown.client.ts` | client build 把 `.mjs?inline` 当物理 CSS 路径或丢失默认导出 | 先剥离 virtual-id query，再按 inline 语义返回 CSS 文本 |
