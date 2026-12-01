# Python GIS 子进程服务（`@map-harness/spatial-python`）

`@map-harness/spatial-python` 为 DeepSeek Harness map 层提供可选、默认关闭（opt-in，`enabled: false`）的 Python 3 GIS 子进程工作器与宿主服务（Cordis 服务名 `spatialPython`）。当宿主机配备 `shapely`/`pyproj`/`scipy`/`numpy`/`geopandas` 时，可在严格隔离的进程边界内补充执行大地测量面积、缓冲合并、拓扑简化与 Moran's I 对账；未启用或缺少 Python 依赖时保持零外部进程开销并诚实降级。

## 配置与 opt-in 策略

- `map/profiles/map-web/cordis.patch.yml` 以 `enabled: false` 默认声明 `spatial-python` 插件，保证无密钥、离线与标准桌面/Web 启动绝不要求 Python 运行时或第三方 wheel。
- 受 Schemastery 校验的插件配置（`map/spatial-python/src/plugin.ts`）包含：`enabled`（布尔，默认 `false`）、`pythonBin`（默认 `'python3'`）、`timeoutMs`（默认 `10_000`，范围 `100..60_000`）、`maxPayloadBytes`（默认 `2 MiB`）与 `maxStdoutBytes`（默认 `2 MiB`）。
- 未启用状态下调用 `service.available()` 返回 `{ enabled: false, available: false, reason: 'disabled' }`，调用 `service.runOp(...)` 直接抛出 `SpatialPythonError('PYTHON_DISABLED', ...)`，不会触发 `spawn`。

## 进程隔离、凭据剥离与安全边界

- **环境变量最小白名单**：`sanitizePythonEnv` 仅向 Python 子进程传递 `PATH`、`HOME`、`LANG`、`LC_ALL`、`TMPDIR`，外加固定隔离变量 `PYTHONNOUSERSITE=1` 与 `PYTHONDONTWRITEBYTECODE=1`；所有 `DEEPSEEK_*`、`AMAP_*`、`TIANDITU_*`、`OPENAI_*`、`AWS_*`、`HTTPS_PROXY`/`HTTP_PROXY` 等凭据与网络代理变量一律剥离，工作目录固定为系统 `tmpdir()` 并以 `python3 -I` 隔离模式启动。
- **I/O 与时间硬界**：序列化 stdin JSON 超过 `maxPayloadBytes` 在启动子进程前拒绝（`PYTHON_PAYLOAD_TOO_LARGE`）；捕获 stdout 超过 `maxStdoutBytes` 立即终止子进程并报 `PYTHON_INVALID_OUTPUT`；运行超时触发 `SIGTERM` 并在 100ms 后升级 `SIGKILL`（`PYTHON_TIMEOUT`）；插件卸载或 `service.close()` 立即向所有在途子进程发送 `SIGKILL`。
- **优雅降级**：可执行文件缺失或不可执行返回 `PYTHON_NOT_AVAILABLE`（`available()` 返回 `available: false`）；JSON 畸形返回 `PYTHON_INVALID_OUTPUT`；缺包（如 `shapely`）由脚本在 JSON 信封内显式失败而不影响宿主稳定性。

## 支持操作与离线基准

- `SPATIAL_PYTHON_WORKER_SCRIPT` 通过单一 JSON-over-stdio 协议支持 `probe`、`area_sq_m`（优先 `pyproj.Geod`，无 `pyproj` 回退 WGS84 椭球近似）、`buffer_union`（`shapely` + 可选 `pyproj` 等距方位投影）、`moran_i` 与 `simplify`（`shapely` `preserve_topology=True`）。
- 单元测试见 `map/spatial-python/tests/spatial-python.spec.mjs`；跨栈吞吐与一致性离线基准见 `map/tests/gis-benchmark.spec.mjs`（实测 10k 要素 MVT v2.1 编码/解码、`generateVectorTileFromDuckDb` 2k 行查询以及 `@map-harness/spatial-statistics` `computeAutocorrelation` 与 Python `moran_i` `< 1e-9` 精度对账）。
