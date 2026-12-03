# 外部数据连接与在线空间检索

English summary lives in the slot row in [../README.md](../README.md); this page is the Chinese normative contract for `spatialConnect` and `spatialSearch`. `spatialConnect` 验证 PostGIS、对象存储和 COG 连接，并提供受界只读 DuckDB 本地导入（`importReadOnly` / `importReadOnlyWithDuckDb`，仅读取本地 GeoJSON/Parquet 不可变发布进会话目录，拦截 symlink/目录穿越/DDL-DML）；独立的 `spatialSearch` 服务按需读取天地图数据，由 `catalog_register.online` 负责不可变登记，不做驻留同步；同一行还声明建筑足迹源 `footprints`，供 `map_refine_aoi` 用真实建筑轮廓细化 AOI（缺省为公共 OSM Overpass，`null` 关闭）。

## 1. 连接验证边界

本项目只留存业务数据；外部通道**不做驻留同步**。连接器交付三件事：

1. **受验证的配置面** —— 部署在 cordis.yml `spatial-connect` 行声明命名连接（`postgis[]`/`objectStores[]`/`cogs[]`，总计 ≤16），加载时逐字段校验（id 单命名空间、host 形状、endpoint 根形状、bucket 字符集、超时界限），任何非法声明**响亮失败**并点名连接。
2. **凭据引用面** —— 配置里只有环境变量**名**（`passwordEnv`/`accessKeyIdEnv`/`secretAccessKeyEnv`/`sessionTokenEnv`/`tokenEnv`，缺省名见 `src/plugin.ts`）；值在加载时一次性解析进内存，绝不进日志、detail 或摘要。缺失/空值在加载时以 `CONNECT_CREDENTIAL_MISSING` 点名变量失败。
3. **协议级连通/认证验证** —— 对每个命名连接执行一次真实协议交换并给出闭表结局。

## 2. 三条协议通道

| 通道 | 交换 | connected 判据 |
|---|---|---|
| PostGIS | SSL 协商（disable/prefer/require）→ 启动报文 → SCRAM-SHA-256（含 ServerSignature 校验）/MD5/cleartext → `SELECT version()` | 认证通过且版本串有界回读 |
| 对象存储 | ListObjectsV2 `max-keys=0`（SigV4 签名，path/virtual-hosted 寻址，会话令牌入 header 与签名词表） | 200 且 XML `KeyCount=0` 无异常字段 |
| COG | ≤3 次 Range 请求读 TIFF 头与首 IFD（classic/BigTIFF × II/MM） | 幂 ≤ 目录字节上限、tile/stripe 结构可判读 |

交换走真实 socket/fetch 语义：读取受 deadline 包裹（静默服务器必到 `timeout`，永不挂起）、abort 信号贯穿（优先于 deadline）、帧违规（长度越界/类型未知/消息乱序）判 `protocol-violated` 而非猜测续读、`Terminate` 收尾、错误路径统一销毁传输。

## 3. 结局词表（`spatial-connect@1`）

`connected` / `auth-rejected` / `unreachable` / `timeout` / `server-refused` / `not-found` / `protocol-violated` / `unsupported-channel` / `invalid-content` / `aborted`。SQLSTATE（28P01/28000/3D000/53300）与 HTTP 401/403/404/301+`x-amz-bucket-region` 各自映射；对象存储对整个对象返回 200（无视 Range）判 `unsupported-channel`，不降级为通过。错误文本 `<code>: <message>`；detail 过 `sanitizeDetail`（任一凭据泄露整条折叠为 `[redacted]`，200 字符有界）。

## 4. 测试通道

- **keyless 契约 lane**（`tests/*.spec.mjs`，自包含脚本服务器）：postgres 15 例（含独立重算的 SCRAM proof 交叉核对与错 ServerSignature 负例）、objectstore 14 例（含 AWS 公开 SigV4 文档向量 `f0e8bdb8…db41` 独立核对签名器）、cog 13 例、contract/service 19 例——凭据永不落盘，脚本服务器按 marker 应答，poll 有界。
- **key-activated 复验 lane**（`tests/live.spec.mjs`）：部署方填 `SPATIAL_CONNECT_POSTGRES_*`/`SPATIAL_CONNECT_S3_*`/`SPATIAL_CONNECT_COG_*` 后同一命令对真实端点复验；未声明端点时 node:test 显式计为 skipped（exit 0），不是 connected 或部署验收通过。声明端点后的测试验证返回结局属于闭表且不泄露凭据；部署接入通过还需确认实际结局为 connected，不能仅依据进程退出码。

三个连接族的空声明仍组合为空注册表。map-web 无条件挂载天地图检索；每次 `search()` 通过当前凭据面解析 `TIANDITU_API_KEY`，未配置时明确返回 `SEARCH_NOT_CONFIGURED`，保存 Key 后下一次调用立即生效。

## 5. 在线空间检索

`spatial-connect` 行的 `config.tianditu` 接受以下部署设置；`null` 或未声明表示不启用。凭据声明指向不存在/空环境变量时加载失败。

| 字段 | 默认值 | 范围或约束 |
|---|---|---|
| `apiKeyEnv` | `TIANDITU_API_KEY` | 环境变量名，不是 key 值 |
| `baseUrl` | 天地图官方 HTTPS origin | 无 path/query/userinfo；HTTP 只允许字面回环地址 |
| `timeoutMs` | 10000 | 50–60000，网络读取截止时间 |
| `maxResponseBytes` | 2097152 | 1024–16777216，包含流式响应 |
| `maxConcurrent` | 4 | 1–16，超限明确拒绝，不堆积队列 |
| `maxCoordinates` | 20000 | 4–1000000，单页/行政区响应的坐标上限（计入闭合顶点） |
| `splitThreshold` | 200 | 1–10000，bbox 检索声明总数超过该阈值时触发自适应 2×2 四叉树分幅 |
| `minCellSpanDeg` | 0.001 | 0.00005–10，最小格网跨度（度），到达后停止继续切分 |
| `maxTileDepth` | 8 | 0–16，四叉树最大切分深度（0 表示关闭空间切分） |
| `maxRetries` | 2 | 0–8，限流/超时/鉴权拒绝/临时不可用的最大退避重试次数 |
| `retryDelayMs` | 250 | 0–10000，基础重试退避毫秒数（按重试次数线性放大） |

服务将模型 JSON 解析为四种请求：`geocode`（地址候选）、`reverse`（给定点的逆编码）、`search`（POI）、`district`（行政区中心或边界）。`search` 必须声明 bbox 或行政区代码之一，不默认城市；未显式传入 `offset` 且未置 `stitch: false` 时默认开启全量自动拼接（`stitch: true`，默认 `limit=20`、`level=12`，不设人工前 N 条或页数上限），显式传入 `offset` 或 `stitch: false` 保留单页语义（默认 `limit=10`）。全量拼接由厂商无关的 `stitch.ts` 内核驱动：对 bbox 先探测首页，总数超过 `splitThreshold` 或供应商分页触顶时自动递归 2×2 切分并跨页/跨幅按 `poi_id`（`hotPointID`）或归一化坐标+名称/地址去重，对 `region` 查询全量翻页并在触顶时如实标记 `truncated` 与局限说明。挂载 `lbsKeyring` 时每次 HTTP 尝试逐请求选键并上报 `success`/`rate-limited`/`permission-denied`/`unavailable`，限流或鉴权拒绝后自动轮换至健康槽位重试；重试耗尽时默认拒绝返回不发布残缺数据，传 `allow_partial: true` 可保留已收集要素并在 `stitch` 中如实报告 `coverage: 'partial'` 与 `failedTiles`。坐标明确标记 CGCS2000 地理坐标 `EPSG:4490`；范围框不被解释为行政边界，单个地理编码候选也不证明地名唯一。

`catalog_register` 的 `online` 与 `path` 互斥，online 不接受调用方覆盖 `crs`。成功后返回单一不可变资源版本、稳定 feature refs、至多五项候选预览、实际查询参数/读取时间/供应商总数，以及拼接模式下的覆盖度（`coverage`）、`pages_fetched`、`tiles_fetched`、`deduplicated_count`、`truncated` 与可选 `failed_tiles`。`source.result_status` 区分 found 与 empty。几何字节直接进入会话独立目录，不向模型展开整个边界；`retry_of` 只读取原 publication，不重发网络请求。多关键词/多区域检索或补抓失败分幅后可用独立工具 `catalog_merge` 合并去重为一个新的不可变 `res-…@vN` 资源，再由 `catalog_resolve`、分析工具和 `map_add_layer` 消费。导航用途的只读解析走 `map_locate`（无 bbox 为地理编码单候选，带 bbox 显式走 `stitch: false` 单页前 5 候选），不登记、不落库，与登记链路互不冒充。

请求路径由服务固定，模型不能提供 URL；跳转被拒绝，响应错误不回显供应商正文或 key。取消、超时、权限、限流、畸形数据、超量和未配置分别有 `SEARCH_*` 错误码。卸载先撤销服务再取消并等待在途请求，不能在关闭后继续发布数据。

## 6. 建筑足迹源（`footprints`）

`spatial-connect` 行的 `config.footprints` 声明供 `map_refine_aoi` 使用的建筑足迹读取面。省略该键时启用公共 OSM Overpass 端点并发出真实第三方请求；`footprints: null` 关闭，调用返回 `FOOTPRINTS_NOT_CONFIGURED`。map-web 档案只配置 `tianditu`，因此部署默认使用公共 Overpass，直到部署方显式声明私有端点或关闭。

| 字段 | 默认值 | 范围或约束 |
|---|---|---|
| `baseUrl` | `https://overpass-api.de/api/interpreter` | HTTPS（HTTP 仅限字面回环）；无 userinfo、查询串或片段 |
| `timeoutMs` | 45000 | 500–120000，单次尝试截止 |
| `maxResponseBytes` | 8388608 | 1024–33554432，流式读取上限 |
| `maxConcurrent` | 2 | 1–4，超限返回 `FOOTPRINTS_RATE_LIMITED` |
| `maxRetries` | 1 | 0–2，仅 429/5xx/传输失败重试，4xx 不重试 |
| `licence` | `ODbL 1.0 (OpenStreetMap contributors)` | 随结果携带；私有源可改名 |
| `attribution` | `© OpenStreetMap contributors` | 随结果携带 |

请求边界：bbox 跨度 ≤ 0.05°、可选 `building` 标签筛选（≤64 字符）、`limit` 1–500（默认 200）。只解码带 `building` 标签的闭合 way，多边形关系不重建并列入限制；返回 WGS84 Polygon FeatureCollection，返回元素数达到 `limit` 时如实置 `truncated`。错误以 `FOOTPRINTS_*` 具名（未配置、不可达、取消/已关闭、限流、超量、响应非法、源非法）；detail 与结果不携带端点凭据。该服务只读、不发布产物、不做驻留同步；`map_refine_aoi` 在无源或源失败时返回 `REFINE_SOURCE_UNAVAILABLE` 并保持候选不变。

## 7. 检索验证与部署限制

`node --test --experimental-strip-types map/spatial-connect/tests/search-stitch.spec.mjs` 覆盖厂商无关自动翻页/四叉树分幅、跨幅去重、多 Key 轮换健康上报、默认 fail-closed 与 `allow_partial` 及取消中止；`node --test --experimental-strip-types map/tools/tests/online-discovery.spec.mjs map/tools/tests/catalog-merge.spec.mjs` 使用真实回环 HTTP、目录与地图投影，覆盖全量拼接登记、单页兼容、`map_locate` 单页保护、跨资源合并去重与幂等重试。`node --test --test-name-pattern='^spatial workflow: online search' map/arcgis-mcp/tests/composition.e2e.mjs` 从真实 dsh map-web profile 与浏览器运行单页及多页分幅自动拼接单图层检索、登记、上图和恢复；模型与数据供应商为隔离替身。

真连入口为 `MAP_SPATIAL_SEARCH_LIVE=tianditu node --env-file=.env --test --experimental-strip-types map/tools/tests/online-discovery-live.spec.mjs`。当前部署的 geocode、POI search、reverse 三个面已验证；administrative 端点返回 CloudWAF HTTP 418，属于外部阻塞，不算边界检索通过。该面有独立 `MAP_SPATIAL_DISTRICT_LIVE=1` 复验开关，未启用时明确 skipped；接口恢复后必须通过 Polygon 结果断言，不能用中心点或矩形代替。
