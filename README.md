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

## 设计文档

- [docs/connection-state.md](docs/connection-state.md)：各平台客户端怎么连接自部署或 Circle 云、设备配对、保存哪些状态（草案）

## 目录

`core/` 是各平台共用的部分，`desktop/` 是桌面端；以后还会有 Web、iOS、iPadOS、Android。见设计文档第 3 节。

## 待定

- **UI 框架**：desktop 的页面暂时用原生 JS 写；Web 和移动端用什么（React、React Native、Flutter……）待团队决定，定了之后 desktop 的页面可以一起换
- 设计系统和视觉风格（现在沿用 dev-desktop 的样式）
