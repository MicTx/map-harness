# DeepSeek Harness 地图图层

[English](README.md) | 中文

在 DSH Web 对话里绘制点、路线和多边形。最新地图显示在回答下方，展开已完成的步骤可查看本轮其他地图。这个社区插件新增两个工具，保留已有工具、界面布局和模型设置。

## 安装

先在 [package.json](package.json) 查看支持的 DSH 版本。在「插件 → 实验性插件」启用「自定义插件索引」，打开「发现」，添加下方索引，选择「地图图层」。核对来源和提交后安装。

```text
https://raw.githubusercontent.com/MicTx/dsh-plugin-map/main/index.json
```

已安装 Git 和 pnpm 时，也可以使用命令行。

```sh
dsh plugin --profile web add git+https://github.com/MicTx/dsh-plugin-map.git#v0.1.0
dsh web
```

卸载时运行 `dsh plugin --profile web remove dsh-plugin-map`，然后重启 Web。

## 试画一张地图

> 用 map_view 画一条依次经过 [120.137,30.250]、[120.150,30.255] 和 [120.157,30.247] 的路线。三个站点单放一个点图层，告诉我路线全长多少公里。

点击图层可切换显隐，拖动地图可平移。聚焦地图后，可以用方向键平移、加减键缩放、Home 键显示全图。地图使用经纬网，不下载底图瓦片。每次结果独立保存，修改数据时请让模型用所需图层重新绘图。

- `map_view` 单次支持最多 8 个图层、合计 200 个要素和 2,000 个坐标点。每层包含唯一的 `name` 和 GeoJSON Feature 数组 `features`。几何类型支持 Point、LineString 和 Polygon。坐标使用 WGS 84 的 [经度, 纬度]，属性仅保留 `properties.name`。长度和面积按球面估算。请使用不包围极点的简单闭合多边形，内环须位于外环内且彼此分离。工具不检查自相交。
- `map_search` 默认在给定点位中按名称查找。可试用 `{"query":"码头","points":[{"name":"东码头","coordinates":[120.137,30.25]}]}`。

## 数据与可选在线搜索

本地绘图和计算无需地图密钥。对话、工具参数和结果可能进入 DSH 会话记录和模型请求。请仅使用允许发送给当前模型的坐标。

需要在线搜索时，在启动 DSH 前通过宿主环境变量 `DSH_PLUGIN_MAP_TIANDITU_KEY` 设置你自己的天地图服务端密钥。请勿将密钥写入对话或文件。配置密钥后，指定 `provider: "tianditu"` 的调用会经 HTTPS 将查询词和密钥发送给天地图。工具最多返回 10 个 CGCS2000 点位，供近似展示。清除变量并重启即可关闭在线查询。模型凭据由 DSH 管理。

遵循 [PolyForm Noncommercial 1.0.0](https://polyformproject.org/licenses/noncommercial/1.0.0/)，商业使用须另行取得书面许可。
