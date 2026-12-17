# Map Harness

English | [中文](README.zh.md)

Map Harness 是可自托管的地图 AI 助手。你用自然语言提问，地理信息系统（GIS）完成计算，你可以打开图层核对答案。

**西边有两个居民点，东边只有一个。只能建一座服务站，建在哪边能让更多人在十分钟内步行到站？**

Map Harness is a self-hosted AI workspace for geographic analysis. Two settlements lie to the west and one to the east. Where would you build a single service center to reach more people within a ten-minute walk?

[选址实验 · GIS](map/docs/first-analysis/README.md) · [工具与会话 · AI & Harness](map/docs/agent-loop/README.md) · [快速开始 · Quick start](#run)

![A map session importing data, computing a buffer, styling a layer and exporting GeoJSON](docs/assets/demos/scenario-3-data-viz-export.gif)

*合成数据演示，留意图层和图例如何变化。 · This recording uses synthetic data. Watch the map layers and legend change as the conversation progresses.*

<a id="dual-system-capability-matrix"></a>

## 哪个站覆盖更多人？ · Which site serves more people?

合成样例中，西边两个居民点共 150 人，东边一个居民点有 200 人。数点会选西站，按十分钟内能到站的人数算，东站多覆盖 50 人。

In the [worked example](map/docs/first-analysis/README.md), two western settlements have 100 and 50 residents. A single eastern settlement has 200. On the test walking network, **the west site reaches 150 people and the east site reaches 200**. Counting dots and counting people lead to opposite choices.

| 方向 · Interest | 试一试 · Try this | 入口 · Start here |
| --- | --- | --- |
| GIS | 把预算从 10 降至 5，哪座站还能建？ · Cut the budget from 10 to 5. Which site is still feasible? | [Site selection](map/docs/first-analysis/README.md) |
| AI | 隐藏图层后，怎样确认操作生效？ · Check the map after the agent hides a layer. | [Observe, act and check](map/docs/agent-loop/README.md#observe) |
| Harness | 数据更新后，怎样核对昨天的结果？ · Trace a restored layer to its input version. | [Follow a call](map/docs/agent-loop/README.md#trace) |

<a id="run"></a>

<a id="run-from-source"></a>

## 从源码启动 · Quick start from source

请先安装 Git、Node.js 和 pnpm，版本要求见下方。Linux 和 macOS 还需要 C 编译器。

Use a Git checkout with Node.js `^24.22.3 || >=26.13.1` and pnpm `11.28.5`. Linux and macOS also need a C compiler. See [development prerequisites](docs/development.md).

```sh
git clone https://github.com/MicTx/map-harness.git
cd map-harness
pnpm install
node map/bin/build-web.mjs
node map/bin/map-harness.mjs web
```

打开终端打印的网址，添加一个空目录作为工作区，在「设置 → 模型」配置模型。没有密钥也可以运行选址教程中的本地测试。

Open the URL printed in the terminal, normally `http://127.0.0.1:6425`. Add an empty folder as a workspace and configure a [provider](docs/user/guide/providers.md) under **Settings → Models**. For DeepSeek you can also set `DEEPSEEK_API_KEY` before launch.

> 试着问「用离线地名查找乌鲁木齐市，移动地图到那里，告诉我定位精度有什么限制。」
>
> Try asking “Look up Urumqi in the offline place list, move the map there and explain how precise the location is.”

The map should move near the city. The offline place list gives approximate positions. You can also [run the site selection test](map/docs/first-analysis/README.md#verify) without a model key.

> [!WARNING]
>
> 开发预览版。请先用合成数据试跑。智能体可以执行命令、读写文件并访问网络，模型和地图服务可能收到请求中的数据。
>
> Developer preview. The agent can run commands, read and write files, and access the network. A self-hosted instance can still send data to model and map providers. Read the [safety guide](SAFETY.md), start with synthetic data and back up before upgrading.

Source checkouts use `~/.map-harness-dev/<checkout-key>` by default. Stable service packages use `~/.map-harness`. Set `MAPHARNESS_HOME` to choose a data directory. [Installation and migration (Chinese)](map/docs/installation.md) · [Releases](https://github.com/MicTx/map-harness/releases)

<a id="end-to-end-demonstrations"></a>

<a id="map-harness-capability-catalog"></a>

## 按任务看演示 · Explore by task

- [三维定位 · Locate a place in 3D](docs/assets/demos/scenario-1-locate-aoi-3d.gif) · Find an area of interest and zoom in on buildings.
- [历史影像 · Compare historical imagery](docs/assets/demos/scenario-2-wayback-compare.gif) · Switch imagery versions over the same extent.
- [统计与选址 · Compare sites](docs/assets/demos/scenario-4-stats-access-siting.gif) · Inspect thematic maps, accessibility and candidate scenarios.
- [编辑与撤销标注 · Edit and undo annotations](docs/assets/demos/scenario-5-annotations-collab.gif) · Check a proposed location, revise the annotation and export it.

<a id="architecture-overview"></a>

<a id="deepseek-harness-capability-catalog"></a>

<a id="developer-commands"></a>

<a id="documentation"></a>

## Harness 在哪里起作用？ · What does the harness do?

模型提出下一步，空间工具完成计算。Harness 负责组织调用并记录结果，让你重开会话后还能核对当时用的是哪一版数据。

The model proposes a step. Spatial tools calculate the result. The harness is the runtime that coordinates those steps and records tool calls, results and map changes in a session. You can trace the number 200 to a table row and reopen the session to check which layer was selected.

[地图插件 · Map plugins](map/README.md) · [空间工具 · Spatial tools](map/tools/README.md) · [Map Computer Use](map/map-cua/README.md) · [DeepSeek Harness architecture](docs/architecture.md) · [编写插件 · Write a plugin](docs/user/develop/basic/index.md)

<a id="contributing"></a>

<a id="license"></a>

## 反馈与许可 · Feedback and license

[Report an issue](https://github.com/MicTx/map-harness/issues) with a minimal synthetic example. Remove credentials, real locations and workspace snapshots. See [contributing](CONTRIBUTING.md), the [code of conduct](CODE_OF_CONDUCT.md) and [security reporting](SECURITY.md).

本项目限非商业使用，商业使用需另行书面授权。

Map Harness uses [PolyForm Noncommercial 1.0.0](LICENSE). Commercial use requires separate written permission. The bundled DeepSeek Harness code retains its MIT license. See [third-party notices](THIRD_PARTY_NOTICES.md).
