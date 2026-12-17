# AI-Map / MapX → Map Harness

日常入口只用 Map Harness。旧仓库不需要运行，也不是构建依赖。以下是地图会话内的工具参数，不是 shell 命令。

## 离线地名定位

在地图会话中说「用离线地名查找乌鲁木齐市并移动视图」，或者调用
`map_locate({"query":"乌鲁木齐","offline":true,"bbox":[87.5,43.7,87.8,44]})`。
本地匹配行政区名，优先精确、前缀、再子串，最多返回五个结果。重名先缩小范围，再用候选点设置视图。
不传 offline 则沿用在线服务。源表的坐标基准未经核验，只供大致导航，不作测量、地址解析或行政边界。
AI-Map 33d357c 的 cities.js 有 3,300 项，移入 3,294 项，排除 6 个空坐标；相机高度不是海拔，未导入。

## 把旧数据放进当前工作区

请在代码仓库外的工作区处理个人或业务数据。Git 提交检查和公开源码审计会拦截独立的点位 JSON、MapX 工作区快照及未经核验的 GeoJSON。导入会保留属性，压缩包、截图和其他格式仍需自行检查。

1. 将**需要的单个数据文件**导出到当前会话的工作区。不要上传整个应用目录、密钥文件、数据库、聊天记录或带有敏感属性的原始数据。下面的适配器保留要素属性，先自行去敏。
2. 使用下表中的 `data_import` 参数；默认经纬度按 WGS84 解释，投影坐标需传入准确的 `crs`。不要把 GCJ-02 或 BD-09 直接标作 WGS84。
3. 用返回的 `resource.ref` 调用 `map_add_layer({"ref":"<resource.ref>","layer_id":"stations"})` 上图。多个数据集分别导入，每个使用不同的 name 和 layer_id。样式在 Map Harness 内重新设置。重复导入同一资源名称的新内容会生成新版本。

| 输入 | 参数 |
| --- | --- |
| AI-Map / AIxMap 标准 GeoJSON 导出 | `{"path":"points.geojson","name":"points"}` |
| AI-Map 原始点数组，例如 `[{"id":"p1","longitude":87.6,"latitude":43.8,"name":"示例"}]`，也接受 lng/lat | `{"path":"poi.json","legacy_source":"ai-map","name":"poi"}` |
| MapX WorkspaceStateV2 或含 state 的引擎响应；默认活动数据集，无活动数据集时仅在唯一数据集时选取 | `{"path":"snapshot.json","legacy_source":"mapx","name":"active"}` |
| 同一快照中明确指定数据集 | `{"path":"snapshot.json","legacy_source":"mapx","mapx_dataset":"ds-1","name":"stations"}` |
| 只取某一图层中的已选要素（参数是图层 ID，不是数据集 ID） | `{"path":"snapshot.json","legacy_source":"mapx","mapx_selection":"layer-1","name":"selected"}` |

MapX f5c5b24 的工作区归属、按 ID 去重排序、选择集语义在导入时转换为原生 GeoJSON 及版本化目录资源。
不接受外部引用代替内联要素、跨工作区记录、断开的要素引用、空选择集或冲突参数。
单文件及转换结果不超过 32 MiB，各记录数组不超过 10,000，坐标元组沿用原生 100,000 上限。
导入后的新图层由 Map Harness 的会话日志管理，不会执行旧事件、读取旧服务地址或启动 Pi。
AI-Map 的标准 KML、CSV（点坐标列）、GeoJSON 和 AIxMap 的标准导出走已有导入器。
原应用的 Cesium/Vue 或 React 界面、服务账号、Pi 会话、旧样式及部署脚本保留在归档里，不是这条数据迁移路径的一部分。

源表和 MapX 选择逻辑的 MIT 声明见 [legacy-notices.txt](../tools/legacy-notices.txt)。

## 只导出选中的要素

对已登记的精确资源版本，调用 `data_export({"ref":"<resource.ref>","format":"geojson","feature_ids":["p1","p2"]})`；
也可以用一个已加载图层的 `layer_id` 代替 `ref`。工具按源顺序导出，不接受重复、
不存在或不唯一的 ID，任何一项不匹配都不会发布部分结果。遗漏 `feature_ids` 则保持整份数据导出。

在 Web 图层操作中打开属性表，勾选要素，再点「下载已选要素（本地 GeoJSON）」。
它只下载当前图层已显示且获准读取的所选数据，不发起模型请求，也不在目录发布新制品。
这里仅支持属性表已有内联数据；通过 dataRef 外置的大图层不会在这里另行拉取。
如需对这类图层的精确版本导出已知 ID，或需要版本化制品、重试和其他格式，用上面的原生工具。地图焦点和原有整层导出不变。

[功能承接清单](legacy-map-capability-matrix.md) 区分了原生替代、本轮迁入和尚未承接的工作流。
