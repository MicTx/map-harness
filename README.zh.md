# Map Harness

[English](README.md) | 中文

Map Harness 是可自托管的地图 AI 助手。你用自然语言提问，地理信息系统（GIS）完成计算，你可以打开图层核对答案。

**西边有两个居民点，东边只有一个。只能建一座服务站，建在哪边能让更多人在十分钟内步行到站？**

先猜一个答案。你可以用仓库里的三份样例文件复算，也可以先看下方的地图操作演示。

[跟着案例算一遍](map/docs/first-analysis/README.zh.md) · [看 AI 怎样操作地图](map/docs/agent-loop/README.zh.md) · [从源码启动](#run)

![导入空间数据、计算缓冲区、给图层分级设色，最后导出 GeoJSON](docs/assets/demos/scenario-3-data-viz-export.gif)

*演示使用合成数据。留意右侧图层和图例怎样随对话变化。*

<a id="dual-system-capability-matrix"></a>

## 哪个站覆盖更多人？

在[合成案例](map/docs/first-analysis/README.zh.md)里，西边的两个人口点各代表 100 人和 50 人，东边的一个点代表 200 人。按给定步行网络计算，**西站覆盖 150 人，东站覆盖 200 人**。数点会选西站，按人口算会选东站。

| 你关心什么 | 可以动手做什么 | 从哪里开始 |
| --- | --- | --- |
| GIS 与空间分析 | 对照 10 分钟步行范围和人口表，再把预算从 10 降到 5 | [选址实验](map/docs/first-analysis/README.zh.md) |
| AI 与地图操作 | 让助手隐藏一个图层，核对它看到的地图和你手里的地图是否一致 | [观察、操作、复核](map/docs/agent-loop/README.zh.md#observe) |
| Harness 与插件开发 | 从一次工具调用追到数据版本、会话记录和重新打开的图层 | [跟踪一次调用](map/docs/agent-loop/README.zh.md#trace) |

<a id="run"></a>

<a id="run-from-source"></a>

## 从源码启动

使用 Git 克隆仓库。准备 Node.js `^24.22.3 || >=26.13.1` 和 pnpm `11.28.5`。Linux 和 macOS 还需要 C 编译器。详见[开发环境](docs/development.zh.md)。

```sh
git clone https://github.com/MicTx/map-harness.git
cd map-harness
pnpm install
node map/bin/build-web.mjs
node map/bin/map-harness.mjs web
```

在浏览器打开终端打印的地址，默认是 `http://127.0.0.1:6425`。添加一个空目录作为工作区，在**设置 → 模型**中配置[模型提供方](docs/user/guide/providers.zh.md)。使用 DeepSeek 时也可在启动前设置 `DEEPSEEK_API_KEY`。

> 试着问「用离线地名查找乌鲁木齐市，移动地图到那里，告诉我定位精度有什么限制。」

你应该看到地图移到城市附近。离线地名表只给出大致位置。无需模型密钥也能[运行选址测试](map/docs/first-analysis/README.zh.md#verify)。

> [!WARNING]
>
> 开发预览版。智能体能执行命令、读写文件和访问网络。自托管仍可能向模型或地图服务发送数据。先读[安全说明](SAFETY.zh.md)，用合成数据试跑，升级前备份。

源码实例默认使用 `~/.map-harness-dev/<checkout-key>`。正式服务包默认使用 `~/.map-harness`。可用 `MAPHARNESS_HOME` 指定数据目录。[安装与迁移](map/docs/installation.md) · [版本下载](https://github.com/MicTx/map-harness/releases)

<a id="end-to-end-demonstrations"></a>

<a id="map-harness-capability-catalog"></a>

## 按任务看演示

- [定位与三维视图](docs/assets/demos/scenario-1-locate-aoi-3d.gif) · 从地点搜索进入感兴趣区域，放大查看建筑。
- [对比历史影像](docs/assets/demos/scenario-2-wayback-compare.gif) · 切换影像版本，检查同一范围内的变化。
- [统计与选址](docs/assets/demos/scenario-4-stats-access-siting.gif) · 查看专题图、可达性和候选方案。
- [编辑与撤销标注](docs/assets/demos/scenario-5-annotations-collab.gif) · 核对建议位置，修改标注，再导出。

<a id="architecture-overview"></a>

<a id="deepseek-harness-capability-catalog"></a>

<a id="developer-commands"></a>

<a id="documentation"></a>

## Harness 在哪里起作用？

模型提出下一步，空间工具计算结果。Harness 是组织这些步骤的运行环境。它把工具调用、结果和地图变化记在同一次会话里。你可以回到数据表检查「200」来自哪一行，也可以重新打开会话核对当时选中的图层。

[地图插件与构建命令](map/README.zh.md) · [空间工具](map/tools/README.zh.md) · [地图 Computer Use](map/map-cua/README.zh.md) · [DeepSeek Harness 架构](docs/architecture.zh.md) · [编写插件](docs/user/develop/basic/index.zh.md)

<a id="contributing"></a>

<a id="license"></a>

## 反馈与许可

欢迎[报告问题](https://github.com/MicTx/map-harness/issues)。请用最小合成案例复现，移除密钥、真实点位和工作区快照。另见[贡献指南](CONTRIBUTING.zh.md)、[行为准则](CODE_OF_CONDUCT.zh.md)和[安全漏洞报告](SECURITY.zh.md)。

Map Harness 使用 [PolyForm Noncommercial 1.0.0](LICENSE)，商业使用需另行书面授权。内置的 DeepSeek Harness 代码保留 MIT 许可。详见[第三方声明](THIRD_PARTY_NOTICES.md)。
