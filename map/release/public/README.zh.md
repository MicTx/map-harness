# Map Harness

[English](README.md) | 中文

Map Harness 是一款可自行部署的地图 Agent。你在左侧会话里提出任务，Agent 自主调用地图工具，在右侧地图上移动视图、绘制要素、调整图层。

## 先确认下载了什么

在[版本下载页](https://github.com/MicTx/map-harness/releases) 中查看该版本的附件。仅提供源码的版本需要[从源码构建](https://github.com/MicTx/map-harness#run-from-source)。以下步骤适用于附带 `web-service-release.json` 和对应服务包的版本。

1. 按运行服务的主机选择系统和 CPU，浏览器可以在另一种平台上。请确认清单中列出了对应平台，且附件中有匹配的服务包。Linux 包使用 GNU libc。
2. 对照 `SHASUMS256.txt` 核对归档的 SHA-256，再解压。校验值不一致时停止安装。
3. Windows 运行 `start-web.cmd`，macOS 或 Linux 运行 `./start-web.sh`。按提示配置凭据，打开脚本打印的网址。

预编译服务包无需安装 Node.js、npm 或 Python。Windows 需要 Windows PowerShell。只有按用户安装的托管版随附 `install-map.*` 和 `uninstall-map.*`。

## 第一次使用

先读[安全说明](https://github.com/MicTx/map-harness/blob/main/SAFETY.md)。使用独立的空目录作为工作区，配置模型后，试着问「用离线地名查找乌鲁木齐市并移动地图」。地名表只给出大致位置。

使用 DeepSeek 时需要自己的 API 密钥。模型和在线地图服务可能收到请求中的数据。请先使用[合成选址样例](https://github.com/MicTx/map-harness/tree/main/map/docs/first-analysis)，不要把业务点位、工作区快照或密钥放进问题报告。

## 数据与升级

稳定版默认将会话、凭据与地图资源存放在 `~/.map-harness`，与 DeepSeek Harness 分开。用 `MAPHARNESS_HOME` 更改位置。升级前备份数据目录。需要从旧共享安装迁入选定会话和地图资源时，使用 `manage import`，原数据保留。

## 许可

Map Harness 使用 [PolyForm Noncommercial 1.0.0](https://github.com/MicTx/map-harness/blob/main/LICENSE)，商业使用需另行书面授权。旧版本保留随附许可。内置 DeepSeek Harness 代码保留 MIT 许可。第三方许可和必要的源码要约见[第三方声明](https://github.com/MicTx/map-harness/blob/main/THIRD_PARTY_NOTICES.md)。
