# CareyDock Public · v1.5.1

把账号用量、每日分工和交付进度放到同一个本地工作台。六个示例节点、四个独立的 Google 账号槽和一个 GPT 资源槽，首次运行无需登录。MIT 许可。

![CareyDock 架构](docs/images/03-careydock-architecture.png)

## 五分钟快速上手

1. 准备 **Node.js 22.13+**，建议使用维护中的 LTS。运行 `node -v` 检查版本。直接解压到可写目录，核心服务只导入 Node 内置模块，无需运行 npm install。
2. Windows 双击 `Start-CareyDock.bat`。macOS 执行 `chmod +x Start-CareyDock.command` 后双击。Linux 或任意终端在解压根目录执行 `node _hub/src/server.mjs`。保持终端打开，按 Ctrl+C 停止。部分 Node 版本会提示内置 SQLite 实验性警告。
3. 访问 [健康检查](http://127.0.0.1:4399/api/health)，确认版本。打开 [指挥台](http://127.0.0.1:4399/dock) 查看九条通道，再打开 [每日工作台](http://127.0.0.1:4399/workbench)，试着调整一项任务的星级、时段与完成度。刷新页面验证保存结果。
4. 打开 [MediaDock](http://127.0.0.1:4399/media/)，从演示空间查阅选题、草稿与统计。它由 Hub 首次访问时拉起，用独立的 SQLite 库存储。手动采集或发布前先确认空间和账号。
5. 需要智能体协作时接入 `http://127.0.0.1:4399/mcp`，在支持 MCP 的客户端列出工具，从只读查询开始。见 [客户端与手机接入指南](_t3-integration/README-T3-AND-ORCA.md)。

若端口占用，PowerShell 中先执行 `$env:CAREYDOCK_PORT='4499'` 再启动。macOS/Linux 可执行 `CAREYDOCK_PORT=4499 node _hub/src/server.mjs`。同步修改浏览器和 MCP 地址。请为每个并行实例指定不同的 `CAREYDOCK_DATA_DIR` 和 `CAREYDOCK_MEDIA_PORT`。

## 数据如何流动

```text
T3 Code / ORCA / 本地 CLI  ── HTTP MCP 或 stdio ──┐
浏览器指挥台与工作台       ── REST 与事件流 ───────┤
                                                 Hub
              ┌───────────────────┬───────────────┴──────────┐
       账号台账与通道租约       星级排期、角色与交接        MediaDock
              │                   │                        │
       可选网页桥与 CLI       本地 SQLite 与快照          独立演示空间
```

`_hub/src` 包含路由、配额、计划、周审、交接和 MCP。`_dock-ui` 使用原生 HTML、CSS、JavaScript。`_plugins` 提供 Chrome 扩展和编排指南。`_scripts` 包含 CLI 工具和 Colab 队列。09:00 开工，12:00 午检，13:00 下午接续，17:00 盘点，18:00 交接。桌面通知与自动夜班默认关闭。演示任务不代表外部服务已经执行。

[指挥台截图](docs/images/01-careydock-control-deck.png) · [多工位工作台](docs/images/02-careydock-workbench.png) · [MediaDock](docs/images/04-mediadock-demo.png) · [可编辑架构图](docs/architecture.html)

## Google 全家桶与 5× Ultra 价值矩阵

“5×”指部分 Ultra 方案相对 Pro 的 Gemini 使用上限。5 TB 是 Pro 存储示例。请按 [Google 方案页](https://one.google.com/about/google-ai-plans/) 和本人控制台核对地区、版本、可用量及赠金条件。不同服务的额度不能相加或互换。

| 入口 | 适合安排的工作 | 需要确认的资源 |
| --- | --- | --- |
| Gemini 网页 | 资料整理、提纲、审稿 | 当前账号、会话与周用量 |
| Antigravity | 任务拆解、实现与审核 | 提供方配额、短窗与每日预算 |
| Flow | 分镜、视觉候选、短片 | 生成积分与授权素材 |
| Colab | 可复现实验、批量队列 | GPU、计算单元、权重许可 |
| Drive | 交付包与只读参考资料 | 示例 5 TB、目录权限、剩余空间 |
| Cloud / API | 受控接口验证 | 赠金适用项目、到期时间与计费上限 |

示例数据使用 `pro-1` 至 `pro-4` 和 `shared-gpt-pro`。后者是调度标识，每位操作者使用本人获授权的凭据。面板首屏数值均为模拟值，真实使用前请校准。订阅、接口预算和赠金分别记账。

## CUA Driver + Chrome Use 十线并行示例

一轮发版可分成十条互不覆盖的工作。先在工作台建任务，为每条线指定工位、目录和验收条件。

| 线路 | 分配 | 验收物 |
| --- | --- | --- |
| 01–02 | CUA Driver 分别检查两台主机的本地窗口 | 两份启动记录 |
| 03–06 | Chrome Use 在四个独立标签验证指挥台、工作台、媒体页与文档链接 | 四份页面核对表 |
| 07–09 | 三个 Agent 在独立工作树完成代码、测试、文档 | 三组可独立审核的差异 |
| 10 | 手机连接 T3，核对汇总并确认发布范围 | 一份验收意见 |

同一窗口的输入、共享剪贴板和合并操作串行处理。每条线单独记录完成度和输出路径，最后由主控验收。并发量取决于硬件、工具权限与服务配额。详见 [操作指南](_plugins/skills-pack/computer-chrome-use-guide/SKILL.md)。

## 外部接入与数据边界

- 默认仅监听 `127.0.0.1`。`CAREYDOCK_HOST` 可覆盖监听地址，面板与普通 MCP 仍限制本机。远程端点 `/mcp/remote` 需显式设置至少 24 字符的 `CAREYDOCK_REMOTE_TOKEN` 和 Bearer 头，使用受控加密通道。严禁发布令牌、会话或代理地址。
- 默认在 `_hub` 下创建 `config.local.json`、`data` 与 `snapshots`。`CAREYDOCK_DATA_DIR` 可指定独立存储根目录。首次启动前可在其 `profiles/seed.local.json` 放置与种子结构一致的本地配置，已有数据库优先。`CAREYDOCK_EXAMPLES=0` 关闭新增示例日程。旧示例记录仍保留。
- 在 Chrome 扩展管理页开启开发者模式，加载 `_plugins/chrome-gemini-bridge`，为每个配置选择对应账号和本机地址。T3 集成另行设置 `CAREYDOCK_T3=1`，允许读取本机 T3 配置和计划。绑定浏览器前核对身份，连接器可能下载 GemLatch 并开启 Tailscale Funnel。`CAREYDOCK_BRIDGE=1` 启用可选 GemBridge 管理。
- `CAREYDOCK_MEDIA_PORT` 默认 4488。`CAREYDOCK_MEDIA_STATIONS` 支持逗号分隔工位 ID，空字符串关闭入口。`CAREYDOCK_AUDIT=1` 允许启动时触发媒体巡检。`MEDIADOCK_DATA_ROOT` 可单独指定媒体数据目录。
- 云盘同步需安装 rclone，配置与资产对应的 `gdrive-pro-1` 等远端，并显式设置 `CAREYDOCK_SYNC=1`。先用 dryRun 查看范围。快照可能包含真实项目内容。不要用网盘双向同步运行中的数据库。
- 代码与生图脚本需自行安装相应 CLI 并登录，联系表依赖 FFmpeg。Colab 示例需自行提供可用运行环境、模型权重和推理适配器。先检查 Notebook 与队列，确认费用再运行。外部服务、宿主和授权独立于本包。

## 手机连接与更新

先在原版 T3 登录，绑定手机并实测重连，之后再加入 CareyDock。更新前停用适配、保留用户数据，临时恢复原版并完成更新，确认手机能连接后再装匹配的适配版本。公开版采用手动换包，不向任何私有更新源发请求。参见 [备份、编译与回滚步骤](_t3-integration/README-T3-AND-ORCA.md)。

分发时从干净源码包开始，只提交代码、通用示例和审核过的图片。运行目录、账号配置、项目快照、日志和浏览器资料一律留在本地。参见 [MIT 许可](LICENSE)。
