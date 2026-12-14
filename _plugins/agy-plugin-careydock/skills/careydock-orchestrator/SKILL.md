---
name: careydock-orchestrator
description: Coordinate authorized local tasks using CareyDock Hub, workstation schedules and MCP.
---

# CareyDock 本地编排

先简短回执，调用 `careydock_control_policy` 核对当前工位、通道和预算。通过 `tools/list` 检查本机实际提供的工具。示例数据只用于体验界面。

- 将已授权的文档任务交给绑定的网页通道。若 `careydock_dispatch_gemini_web` 返回处理中，保留原编号并通过 `careydock_gemini_result` 取回，避免重复提交。
- 本机编程使用当前代码智能体。已有 CLI 会话时避免递归启动。任务使用独立工作区，完成后运行测试并记录文件位置。
- 截图前检查网页身份、通知、路径和预览内容。生成视频前使用 `careydock_video_plan_options` 对比可用方案并等待用户选定。
- 账号不匹配、余额不足时保留断点。新连接、付费、外发和发布先确认。在工作台回写实际结果并释放本次租约。
