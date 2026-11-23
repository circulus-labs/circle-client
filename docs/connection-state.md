# 客户端：连接与状态记录设计（草案 v2）

> 状态：草案，待讨论。v2 根据第一轮讨论修改：
> 正式桌面端放在新目录 `circle-client/desktop/`，以后还有 iOS、iPadOS、Android、Web；
> 一个用户的 VM 会同时被多个已授权的设备连接。

## 1. 结论先行

1. **正式客户端只和网关说话**（Circle 客户端协议），不再直连 agent-host。（以前直连 agent-host 的测试工具 `dev-desktop` 已经删掉；调试 agent-host 用 circle-agent 的 `probe`。）
2. **自部署也带网关**（已确定）：自部署 = `docker compose` 起 agent 容器 + 一个单用户模式的 circle-gateway，两者是独立的服务。这样无论云还是自部署，客户端的连接代码都是同一套。网关和容器怎么摆、谁连谁，见 [circle-docs/deployment.md](../../circle-docs/deployment.md)。
3. **每台设备有自己的凭证**，由服务端（云上是 circle-server，自部署是网关）登记、可以单独吊销。客户端只保存"我这台设备"的凭证。
4. **对话历史以服务端为准**，客户端本地只是缓存。
5. **一个客户端只绑定一个 Circle**（云账号或自部署服务器），不做多连接列表。要换就退出后重新设置。

## 2. 为什么必须经过网关

第一版设计让客户端在自部署时直连 agent-host。考虑到多设备，这条路走不通：

| 需求 | 直连 agent-host 时 | 经过网关时 |
|---|---|---|
| 桌面和手机同时在线 | agent-host 只服务一个连接，后来的会顶掉先来的（关闭码 4000） | 网关为每个用户维护一条到容器的连接，可以挂多个客户端 |
| 新设备看到以前的对话 | dsh 没有读取历史的接口，只有本机缓存，换台设备就看不到 | 网关保存事件日志，按游标补发 |
| 手机丢了要单独撤销 | 所有设备共用一个 `CIRCLE_AGENT_TOKEN`，换 token 就得所有设备重新配置 | 每台设备一个凭证，单独吊销 |
| 一台设备回答了卡片，另一台的卡片要消失 | 做不到 | 网关广播卡片关闭事件 |

这些正好就是 circle-gateway README 里写的职责（多端同步、断线补发）。所以自部署也需要它，只是以单用户模式运行。
`CIRCLE_AGENT_TOKEN` 变成网关和容器之间的内部凭证，用户和客户端都不再接触。

## 3. 多平台怎么共用

```
circle-client/
  core/        平台无关的 TypeScript：协议客户端、连接状态机、历史缓存合并、配置迁移
  desktop/     Tauri 2。core 跑在页面里，原生能力（钥匙串、文件、HTTP、WebSocket）由 Rust 插件提供
  web/         浏览器。core 跑在页面里
  ios/ android/  以后用 desktop/ 的 Tauri 工程出（Tauri 2 支持移动端），见第 9 节
```

core 不直接访问存储和网络，平台通过适配器把这些能力提供给它：

| 适配器 | desktop | Web | iOS / iPadOS | Android |
|---|---|---|---|---|
| `SecretStore`（设备凭证） | 系统钥匙串（Keychain / 凭据管理器 / Secret Service，Rust 的 keyring） | 不存：用 HttpOnly cookie，由网关签发 | Keychain | Keystore |
| `KeyValueStore`（配置） | 应用数据目录下的 `kv/config.json` | `localStorage` | `UserDefaults` / 文件 | `DataStore` |
| `CacheStore`（历史缓存） | 应用数据目录下 `cache/` 里的文件 | IndexedDB | 文件 / SQLite | 文件 / SQLite |
| 网络 | Tauri 的 http / websocket 插件（请求从 Rust 发出） | 浏览器 `WebSocket` | 平台 WebSocket | 平台 WebSocket |

所以下面的数据结构是**跨平台的规范**：TypeScript 客户端直接共用 core；如果移动端以后用原生语言写，就按同一份规范实现。

## 4. 客户端保存的状态

每个客户端安装只有一份：

```jsonc
// KeyValueStore: "config"
{
  "schemaVersion": 1,
  "binding": null                    // null = 还没设置，显示欢迎页
}
```

设置完成后：

```jsonc
{
  "schemaVersion": 1,
  "binding": {
    "kind": "self-hosted",           // 或 "cloud"
    "baseUrl": "https://circle.my-home.example",   // 云的话是内置的默认地址
    "serverId": "srv_…",            // 服务端身份，从 /v1/info 获得，用来发现"服务器被重置了"
    "label": "家里的 Circle",
    "device": { "id": "dev_…", "name": "Lawrence 的 MacBook" },
    "account": { "id": "u_…", "displayName": "…" },   // 只有云才有
    "boundAt": "2026-11-19T10:00:00Z"
  },
  "ui": { "theme": "system" }
}
```

```jsonc
// SecretStore: "device-credential"
{ "accessToken": "…", "refreshToken": "…", "expiresAt": "…" }
```

```jsonc
// CacheStore: "history/<serverId>"
{ "cursor": "evt_…", "items": [ … ] }   // 显示用的条目，游标指向已收到的最后一个事件
```

要点：

- **`binding == null` 就是"需要首次设置"**，不另外记"是否已完成设置"，避免两个状态对不上。
- **云和自部署只差在怎么拿到设备凭证**（第 5 节），连上以后协议、状态、缓存完全一样。
- 历史缓存按 `serverId` 分开存。连上时如果 `/v1/info` 返回的 `serverId` 和保存的不一样（例如自部署服务器被重建了），就丢掉旧缓存，提示用户"这台服务器已经重置"。
- 不保存模型、会话 id、工作目录：这些由服务端决定。
- 开发者需要在多个环境之间切换时，用独立的 profile 目录（例如 `CIRCLE_PROFILE=dev` 让 desktop 换一个 `userData`），而不是在产品里做连接列表。

## 5. 首次设置

```
启动 → 读 config（必要时迁移 schema）
 │
 ├─ binding 为空 ──► 欢迎页
 │     ├─ [登录 Circle]           云：现阶段置灰，标"即将推出"
 │     └─ [连接自己部署的 Circle] ──► 自部署设置
 │
 └─ binding 存在 ──► 直接进对话，顶部状态条显示连接过程
```

### 自部署设置

1. **找到服务器**：用户输入地址。desktop 同时探测本机 `http://127.0.0.1:<默认端口>`，找到了就直接列出来。
2. **确认身份**：`GET {baseUrl}/v1/info` 返回 `{ service: "circle-gateway", mode: "single-user", serverId, version, pairing: ["setup-code", "approve-from-device"] }`。不是 Circle、版本太旧，都在这一步告诉用户。
3. **配对，换取设备凭证**，两种方式：
   - **设置码**：网关首次启动时生成一次性设置码，打印在日志里（`docker compose logs gateway`）或通过一条命令显示。第一台设备只能用这种方式。
   - **已有设备批准**：新设备显示一个短码，已登录的设备上弹出卡片"有新设备请求连接：iPhone，短码 4821"，点允许即可。第二台及以后的设备用这种方式最顺手。
4. 网关登记设备，返回 `deviceId` 和凭证。客户端写入 `binding` 和 `SecretStore`，然后进入对话。

如果用户填了公网地址但用的是 `http://` / `ws://`，在配对之前明确警告。

### 云（为以后预留）

1. 点"登录 Circle"后，在系统浏览器里打开 Circle 的登录页。客户端不内嵌登录框，也不接触密码。
2. 登录完成后，浏览器把一次性授权码交回客户端（具体交回方式见第 8 节），客户端拿它换设备凭证。
3. 之后和自部署一样：`/v1/info`、连接网关、拉历史。

现在只做：schema 里允许 `kind: "cloud"`，欢迎页的按钮置灰。

### 设备管理

任何已登录的设备都能在设置里看到"已连接的设备"列表：名称、平台、最近在线时间，可以吊销其他设备，或"退出这台设备"。
列表存在服务端，客户端只负责显示。被吊销的设备下次连接时收到 401，进入 `needs-attention: signed-out`，清掉 `binding` 和凭证后回到欢迎页。

## 6. 运行时状态（不持久化）

```ts
type ConnectionStatus =
  | { phase: 'setup' }                                  // binding 为空
  | { phase: 'connecting' }
  | { phase: 'connected'; agent: AgentState }
  | { phase: 'reconnecting'; attempt: number; nextRetryAt: number }  // 服务器连不上，会自己重试
  | { phase: 'offline' }                                // 本机没网，网络恢复后立即重连
  | { phase: 'needs-attention'; reason: AttentionReason }

type AgentState =                                       // 网关连上了，但 agent 本身可能没准备好
  | 'idle' | 'running'
  | 'waking'                                            // 云：容器在休眠，正在唤醒
  | 'restarting'                                        // 崩溃重启
  | { updating: { from: string; to: string } }          // 更新中，见 circle-docs/agent-updates.md
  | 'unavailable'                                       // 网关在，容器起不来

type AttentionReason =
  | 'signed-out'          // 凭证失效或被吊销 → 回到欢迎页
  | 'server-reset'        // serverId 变了
  | 'client-outdated'     // 低于服务端要求的最低版本
  | 'image-update-needed' // 自部署：agent 新版本需要更新镜像，提示用户执行命令
```

和第一版相比，"被别的客户端顶替"和"模型不一致"这两种原因都去掉了：多设备是正常情况，模型由服务端管。

界面上的处理原则：

- 会自己恢复的（`reconnecting`、`offline`，以及 agent 的 `waking` / `restarting` / `updating`）：顶部细条提示，不打断输入，消息先排队，连上后再发。
- 不会自己恢复的（`needs-attention`）：停止自动重试，显示带操作按钮的横幅。

## 7. 需要网关提供的接口

这些属于客户端协议，定稿时要写进 circle-docs/architecture.md。

> 2026-11-19：网关单用户模式已实现其中的 `/v1/info`、设置码配对、设备列表 / 吊销、`/v1/history`、事件流和卡片关闭广播、agent 状态，类型在 `circle-gateway/protocol`（`@circle/protocol`），说明见 circle-docs/architecture.md「客户端协议」。还没做：已有设备批准配对、access / refresh 两段式凭证、客户端最低版本、`waking` / `updating` 状态。


| 接口 | 用途 |
|---|---|
| `GET /v1/info` | 服务身份、`serverId`、版本、支持哪些配对方式、客户端最低版本 |
| 配对：发起 / 用设置码完成 / 等待已有设备批准 | 换取设备凭证 |
| 凭证刷新 | access token 短期有效，用 refresh token 续期 |
| 设备列表 / 吊销 | 设备管理 |
| 历史：`since=<cursor>` 拉取事件 | 新设备首次加载、断线后补齐 |
| WebSocket 事件流里的卡片关闭广播 | 一台设备回答后，其他设备上的卡片随之消失 |
| agent 状态（含更新状态） | 第 6 节的 `AgentState` |

## 8. 云登录时，浏览器怎么把结果交回客户端

（第一版第 4 个待定问题，换个说法。）登录是在系统浏览器里完成的，登录结束时浏览器要跳转到一个地址，把授权码带回客户端。这个地址有两种写法：

- **自定义协议**：客户端向系统注册 `circle://`，浏览器跳到 `circle://auth/callback?code=…`，系统就会把客户端唤起来。iOS / Android 用同样的机制（Universal Links / App Links）。
- **本机临时端口**：desktop 临时在 `http://127.0.0.1:<随机端口>` 上监听，浏览器跳到这个地址。不用注册协议，但移动端用不了。

这是实现细节，不需要现在决定。建议到做云登录时统一用第一种：所有平台一致；自部署配对根本不经过浏览器，不受影响。

## 9. 待决定

1. **移动端用 React Native 还是原生**。用 RN 的话 core 三端共用；用原生的话，core 只给 desktop 和 Web 用，移动端按第 3、4、6 节的规范重新实现。
2. desktop 的 UI 框架（React 或其他）。core 不依赖它。

已确定：自部署附带网关，所以 desktop 要和单用户模式的网关一起开发。
