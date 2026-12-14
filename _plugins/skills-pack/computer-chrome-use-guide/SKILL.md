---
name: computer-chrome-use-guide
description: Choose a browser or desktop tool for an authorized task and verify the result.
---

# CUA Driver 与 Chrome Use

优先通过应用接口读写结构化内容。网页使用 Chrome Use，原生应用使用已安装的 CUA Driver。工具名称以宿主提供的列表为准。

1. 先限定目标窗口和测试配置。Chrome 使用独立配置打开本地页面，按角色和可见文字定位。提交前确认域名、账号和数据范围。
2. CUA Driver 先读窗口状态，在当前无障碍树内定位控件。执行一步后重新读取状态，窗口重绘后不要沿用旧控件编号。仅在确实需要时截取目标区域。
3. 并行示例见根目录 README。每个浏览器任务分配独立标签和输出目录，同一窗口、键盘焦点或剪贴板只安排一个写入者。使用工位租约保护稀缺账号。
4. 登录、授权、验证码或计费由使用者本人完成。状态不清时暂停提交，按任务编号查询，避免反复点击。确认输出存在后关闭自己创建的临时窗口。
