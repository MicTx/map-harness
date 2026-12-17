# Map Harness

[English](README.md) | 中文

Map Harness 是一款可自行部署的地图 Agent。你在左侧会话里提出任务，Agent 自主调用地图工具，在右侧地图上移动视图、绘制要素、调整图层。

> 我七点从科技园下班，她九点从海岸城下班。想买套五百万以内的婚房，能让我们多吃几顿晚饭。

![深圳婚房选址。地图依次展示工作地点、雨天驾车路线、出站步行路线、超市和公园、餐饮热力、买菜绕行对比和周六看房路线](docs/assets/demos/shenzhen-home.gif)

**周六先看招东小区。** 从东角头站步行回家，招东比海湾近约 48 米。经湾厦嘉润超市买菜，海湾反而近约 34 米。她每天走，他偶尔买菜，所以先按她的路线试一次。晚上九点从店里出发，坐地铁再走回家，九点半能进门吗？

*同一场 Magpie DeepSeek V4.1 Flash 会话的 7 个结果画面，按主题剪辑。候选小区已预选，驾车路线由天地图、步行路线由 [OSRM](https://routing.openstreetmap.de/)（[© OpenStreetMap 贡献者](https://www.openstreetmap.org/copyright)）预先规划。Agent 在线检索天地图地点，在高德底图（© 高德地图）上叠加路线、绘制餐饮热力图并比较距离。人物和预算为虚构设定，房价、在售情况、营业时间及夜间通勤全程待核实。*

[从源码启动](#run) · [下载发行版](https://github.com/MicTx/map-harness/releases) · [不用模型密钥试算一次](map/docs/first-analysis/README.zh.md#verify)

<a id="dual-system-capability-matrix"></a>

<a id="end-to-end-demonstrations"></a>

<a id="map-harness-capability-catalog"></a>

## 从项目数据到现场核查和方案比选

**自然资源调查 · 地块东侧的厂房是新建的吗？**

让支持图像输入的模型比对同一视角下的两期影像，标出疑似新增的屋顶。上期树冠遮挡的地方留给外业人员核查。拍摄日期不明时，不能用影像发布日期推断施工时间。

**住建部门 · 排水改造完工后，哪些地方仍反复积水？**

在改造范围图上叠加完工后几场暴雨的报修记录，找出多次报修的位置。例如，可以将路口雨水箅和车库坡道列为两处核查点，现场对照管线图确认水从哪里来。分享前去掉住户姓名、电话和门牌号。

**社区规划 · 只能增设一座服务站，哪个方案能让更多居民步行十分钟到站？**

[选址算例](map/docs/first-analysis/README.zh.md)里，西站覆盖两个居民点，共 150 人。东站只覆盖一个居民点，却有 200 人。评审时可以接着问，预算收紧后，东站还建得起吗？算例使用模拟路网，实际项目还要核实小区出入口和绕行路线。

**连锁品牌拓展 · 两个备选网点，哪个能填补现有门店的覆盖空白？**

甲址周边住的人更多，但其中多少人步行十分钟就能到老店？用同一份人口数据和路网，先算现有门店的十分钟步行覆盖人口，再分别加入甲址、乙址重算。每个方案里，同一位居民只计一次。拓展团队可以根据新增覆盖人数安排踏勘，再到现场核实客流。

<a id="run"></a>

<a id="run-from-source"></a>

## 从源码启动

> [!WARNING]
>
> 当前版本为开发预览版。助手可以执行命令、读写文件和访问网络。即使自行部署，模型和地图服务也可能收到请求中的数据。请先阅读[安全说明](SAFETY.zh.md)，用合成数据试跑。

准备好 Git、Node.js `^24.22.3 || >=26.13.1` 和 pnpm `11.28.5`。Linux 和 macOS 还需要 C 编译器。详见[开发环境](docs/development.zh.md)。

```sh
git clone https://github.com/MicTx/map-harness.git
cd map-harness
pnpm install
node map/bin/build-web.mjs
node map/bin/map-harness.mjs web
```

1. 打开终端显示的网址，通常是 `http://127.0.0.1:6425`。
2. 添加一个空文件夹作为工作区，在**设置 → 模型**中配置[模型提供方](docs/user/guide/providers.zh.md)。使用 DeepSeek 时，也可以在启动前设置 `DEEPSEEK_API_KEY`。
3. 把[选址算例的三个 GeoJSON 文件](map/tools/tests/fixtures/facility-decision)复制到工作区，打开地图会话，试着问「把两个候选站和居民点标在图上。按人口给居民点分级设色，列出各点人数和总人口。」

打开人口图层的属性表，核对三条记录是否合计 350 人。如果站点遮住了居民点，可以让助手暂时隐藏站点图层。

源码版默认把数据保存在 `~/.map-harness-dev/<checkout-key>`，正式服务包使用 `~/.map-harness`。可用 `MAPHARNESS_HOME` 指定其他目录。升级前请备份数据，详见[安装与迁移](map/docs/installation.md)。

<a id="architecture-overview"></a>

<a id="deepseek-harness-capability-catalog"></a>

<a id="developer-commands"></a>

<a id="documentation"></a>

## 怎样核对助手的操作？

模型决定下一步调用哪个工具，空间分析工具负责计算。Map Harness 在会话里记录工具调用、计算结果和地图变化。

- [检查地图变化](map/docs/agent-loop/README.zh.md#observe)时，可以让助手隐藏一个图层，再对照操作前后的图层列表。
- [追溯计算结果](map/docs/agent-loop/README.zh.md#trace)时，可以重新打开会话，查看计算用的是哪一版数据。

开发者可以从[地图插件](map/README.zh.md)、[空间工具](map/tools/README.zh.md)和[地图操作接口](map/map-cua/README.zh.md)入手，了解[底层架构](docs/architecture.zh.md)或[编写插件](docs/user/develop/basic/index.zh.md)。

<a id="contributing"></a>

<a id="license"></a>

## 反馈与许可

欢迎[报告问题](https://github.com/MicTx/map-harness/issues)。请用最小合成案例复现，移除密钥、真实点位和工作区快照。另见[贡献指南](CONTRIBUTING.zh.md)、[行为准则](CODE_OF_CONDUCT.zh.md)和[安全漏洞报告](SECURITY.zh.md)。

Map Harness 使用 [PolyForm Noncommercial 1.0.0](LICENSE)，商业使用需另行书面授权。内置的 DeepSeek Harness 代码保留 MIT 许可。详见[第三方声明](THIRD_PARTY_NOTICES.md)。
