---
kind: upgrade-guide
description: "Map Harness 要求受支持的 Node.js 版本，配置覆盖中的根工具注册表改用新 ID。"
---

# 更新 Node.js 与 Map 配置覆盖

[English](guide.md) | 中文

## 变更

Map Harness 的源码构建和运行包安装要求 Node.js 24.22.3 及以上的 24.x，或 Node.js 26.13.1 及以上版本。配置覆盖引用的上游工具执行器 ID 改为工具注册表 ID。

## 迁移

1. 安装受支持的 Node.js 版本，并运行 `node --version` 确认。源码构建还需要 Node-API 头文件。
2. 如配置覆盖引用 `tool-executor-native` 或 `tool-executor-ptc`，分别将 ID 改为 `tool-registry-native` 或 `tool-registry-ptc`。运行 `node map/bin/map-harness.mjs --dump-config` 确认配置应用到了对应行。
