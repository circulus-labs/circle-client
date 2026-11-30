# circle-client

Circle 的客户端。整体架构见 [circle-docs/architecture.md](../circle-docs/architecture.md)。

## 职责

- 单一、持续的对话界面：没有"新建对话"，打开就是和自己 agent 的那条对话
- 渲染流式回复、工具进度、后台任务状态（"正在预约"）
- **卡片**：确认、选择、输入，以及以后的凭证输入、验证码、付款确认；凭证卡片的输入直接交给服务端 vault，不经过 agent
- 多端：同一用户多台设备同步；断线重连后补齐
- 只通过 circle-gateway 的客户端协议通信，不直接接触 dsh

## 现在能用的

- [desktop/](desktop/README.md)：桌面端（Tauri 2 + React + TypeScript），macOS / Windows / Linux。连自部署的 circle-gateway：设置码配对、对话、附件、提问和审批卡片、停止、断线重连和离线排队、多设备管理，侧边栏和日程（提醒事项）、文献（论文阅读）面板，设置里的「模型」（选模型和推理强度、填 API key、加自定义端点）。以后的 iOS、Android 也从这里出（Tauri 2 支持移动端）
- **端到端加密（方案 B，分支 `feat/e2e-relay`）**：欢迎页选"端到端加密"，粘贴 agent 给的 `circle://pair?…` 配对码。之后所有请求和消息都经过加密通道（`core/src/e2e.ts`，基于 circle-gateway 的 `@circle/e2e`），中继看不到内容；设备私钥和中继凭证存在系统钥匙串。设计见 circle-docs/e2e-relay.md
- [core/](core)：`@circle/client-core`，平台无关的 TypeScript：协议客户端、连接状态机、历史缓存、发件箱、附件上传、提醒事项和服务器功能（随历史一起缓存）、配置和凭证（通过平台适配器存取）。`pnpm test` 用网关的假 agent 跑，不花 token。

## 包的关系

```
circle-gateway/protocol     @circle/protocol      协议类型、常量、解析函数（零依赖）
        ▲  link:../../circle-gateway/protocol
circle-client/core          @circle/client-core   平台无关：连接、历史缓存、发件箱、附件上传
        ▲  link:../core
circle-client/desktop       circle-desktop        Tauri 应用
                              页面（Vite）：React 界面 + shell.ts（在页面里跑 core）
                                           + marked、DOMPurify（Markdown）
                              src-tauri（Rust）：文件存储、系统钥匙串、保存对话框、角标
                                           + http / websocket / notification / opener / dialog 插件
```

- 三个包都不发布到 npm，靠 pnpm 的 `link:` 互相引用，所以本地开发要按 protocol → core → desktop 的顺序构建，并且 circle-gateway 要和 circle-client 放在同一个父目录下。
- `@circle/protocol` 放在 circle-gateway 里，因为网关是协议的维护方；客户端只读不改。改协议要同时看两个 repo。
- 打包时 Vite 把 core、protocol 和界面打成一个页面，Rust 把它嵌进可执行文件；安装包里没有 `node_modules`。见 [desktop/README.md](desktop/README.md) 的「打包和发布」。

## 设计文档

- [docs/connection-state.md](docs/connection-state.md)：各平台客户端怎么连接自部署或 Circle 云、设备配对、保存哪些状态（草案）

## 目录

`core/` 是各平台共用的部分，`desktop/` 是桌面端；以后还会有 Web、iOS、iPadOS、Android。见设计文档第 3 节。

## 已经决定的

- **客户端技术**：Tauri 2 + React + TypeScript（2026-11-23）。界面只通过 `desktop/src/bridge.ts` 的 `CircleBridge` 和平台说话；Tauri 外壳在 `desktop/src/shell.ts`
- **设计语言**：只用光和影，不用彩色，按钮都是圆形或胶囊形，见 [circle-docs/design.md](../circle-docs/design.md)

## 待定

- 移动端：iOS 版已经能在模拟器里跑（同一个 Tauri 工程，原生 Liquid Glass 标签栏，见 [desktop/README.md](desktop/README.md#ios)）；推送通知、iPad 布局、真机签名和 Android 待做
- Web 版：再写一个 `CircleBridge` 的浏览器实现即可复用界面，但浏览器里凭证只能放在页面或 cookie 里，方案待定
- 安装包签名：macOS 要 Apple Developer 账号（签名 + 公证），Windows 要代码签名证书；现在发布的安装包都没签
