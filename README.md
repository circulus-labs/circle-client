# circle-client

Circle 的客户端。整体架构见 [circle-docs/architecture.md](../circle-docs/architecture.md)。

## 职责

- 单一、持续的对话界面：没有"新建对话"，打开就是和自己 agent 的那条对话
- 渲染流式回复、工具进度、后台任务状态（"正在预约"）
- **卡片**：确认、选择、输入，以及以后的凭证输入、验证码、付款确认；凭证卡片的输入直接交给服务端 vault，不经过 agent
- 多端：同一用户多台设备同步；断线重连后补齐
- 只通过 circle-gateway 的客户端协议通信，不直接接触 dsh

## 现在能用的

- [desktop/](desktop/README.md)：桌面端第一版（Electron）。连自部署的 circle-gateway：设置码配对、对话、提问和审批卡片、停止、断线重连和离线排队、多设备管理。
- [core/](core)：`@circle/client-core`，平台无关的 TypeScript：协议客户端、连接状态机、历史缓存、发件箱、配置和凭证（通过平台适配器存取）。`pnpm test` 用网关的假 agent 跑，不花 token。
- [dev-desktop/](dev-desktop/README.md)：直连一个 circle-agent 容器的测试工具，绕过网关，调 agent-host 时用。

## 包的关系

```
circle-gateway/protocol     @circle/protocol      协议类型、常量、解析函数（零依赖）
        ▲  link:../../circle-gateway/protocol
circle-client/core          @circle/client-core   平台无关：连接、历史缓存、发件箱、附件上传
        ▲  link:../core
circle-client/desktop       circle-desktop        Electron：主进程 + preload + 页面
                              + ws（主进程的 WebSocket）
                              + marked、DOMPurify（页面渲染 Markdown）
```

- 三个包都不发布到 npm，靠 pnpm 的 `link:` 互相引用，所以本地开发要按 protocol → core → desktop 的顺序构建，并且 circle-gateway 要和 circle-client 放在同一个父目录下。
- `@circle/protocol` 放在 circle-gateway 里，因为网关是协议的维护方；客户端只读不改。改协议要同时看两个 repo。
- `dev-desktop/` 是独立的测试工具，不依赖上面任何一个包。
- 打包时 desktop 不带 `node_modules`：`scripts/build.mjs` 用 esbuild 把主进程连同 core、protocol、ws 打成一个 `dist/main.js`，marked 和 DOMPurify 拷到 `renderer/vendor/`。所以 desktop 的依赖全部是 devDependencies。见 [desktop/README.md](desktop/README.md) 的「打包和发布」。

## 设计文档

- [docs/connection-state.md](docs/connection-state.md)：各平台客户端怎么连接自部署或 Circle 云、设备配对、保存哪些状态（草案）

## 目录

`core/` 是各平台共用的部分，`desktop/` 是桌面端；以后还会有 Web、iOS、iPadOS、Android。见设计文档第 3 节。

## 待定

- **UI 框架**：desktop 的页面暂时用原生 JS 写；Web 和移动端用什么（React、React Native、Flutter……）待团队决定，定了之后 desktop 的页面可以一起换
- 设计系统和视觉风格（桌面端现在是"圆"的外观：圆形 / 胶囊按钮、悬浮的输入框）
- 安装包签名：macOS 要 Apple Developer 账号（签名 + 公证），Windows 要代码签名证书；现在发布的安装包都没签
