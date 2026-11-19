# Circle Dev（桌面测试客户端）

一个 Electron 桌面应用，直接连**一个** circle-agent 容器，用来手动测试 Circle 的单会话体验：聊天、提问卡片、审批卡片、工具调用过程。

> 这是测试工具，不代表 Circle 客户端的正式技术栈（仍待团队决定，见 [../README.md](../README.md)）。
> 正式客户端只连 circle-gateway；网关做出来之前，由这个应用暂时扮演网关加客户端。

## 运行

先按 [circle-agent 的 README](../../circle-agent/README.md) 把容器跑起来（`docker compose up -d`），然后：

```bash
cd circle-client/dev-desktop
```

```bash
pnpm install
```

```bash
pnpm start
```

第一次启动时，Electron 会自动下载自己的二进制，大约 100MB。

默认配置读取 `../../circle-agent/.env` 中的 `CIRCLE_AGENT_TOKEN`、`HOST_PORT`、`CIRCLE_MODEL`、`CIRCLE_SESSION`，所以容器能用 probe 连上的话，这里不用配置就能连。想换成别的 `.env`，可以用环境变量 `CIRCLE_ENV_FILE` 指定路径。界面右上角的齿轮可以修改地址、token、模型（`provider/model`）和会话 id，改完后会重新连接。

## 能测什么

- **对话**：Enter 发送，Shift+Enter 换行。消息走 `session/query`，所以 `/compact`、`/plan`、`/goal`、`/permission <preset>` 这些命令也能用。
- **提问卡片**：模型调用 `ask_user_question` 时，卡片会出现在对话里。单题单选点一下选项就提交；多题或多选需要点「提交」；也可以输入自定义回答，或者点「跳过」。
- **审批卡片**：dsh 申请提升权限时（比如目前容器里没有可用沙箱，bash 会申请 `danger-full-access`）会出现审批卡片，可以选「允许这一次」或「拒绝」。
- **工具调用**：每次工具调用显示为一个小标签，点开能看到命令或参数，以及输出。
- **断线**：断开后会自动重连。重连后，还没回答的卡片由 agent-host 重新发来，早已失效的卡片会标成「已失效」。agent 运行时重启后，客户端会自动重新初始化。
- **被顶替**：agent-host 同一时间只服务一个连接。用 probe 连同一个容器时，这个应用会显示「已被顶替」，并且不会抢回连接；点「重连」即可。

## 注意

- **没有逐字流式输出**：dsh SDK 每一步给的是完整消息，所以回复是一段一段出现的。
- **对话记录保存在本机**：SDK 没有读取历史的接口，`session/resume` 只推送之后的新事件，所以客户端把对话存在 `~/Library/Application Support/Circle Dev/transcripts/`。设置里的「清空本地记录」只清这份显示记录，不影响 agent 里的会话。
- **token 不进页面**：token 只在主进程里使用；在设置里输入的 token 会用系统钥匙串加密保存（Electron `safeStorage`）。
- **没有停止按钮**：SDK 协议还没有中断当前回复的方法。

## 开发

| 文件 | 作用 |
|---|---|
| `src/main.js` | Electron 主进程：窗口、设置、token、对话记录持久化、IPC |
| `src/agent-client.js` | 连接 agent-host：鉴权、`initialize`、`session/resume`、自动重连，运行时重启后重新握手 |
| `src/transcript.js` | 把 SDK 帧归并成显示条目：消息、工具、卡片、错误 |
| `src/preload.cjs` | 页面能调用的唯一接口 |
| `renderer/` | 界面（原生 JS + CSS，用 marked 和 DOMPurify 渲染 markdown） |
| `scripts/smoke.js` | 不开窗口的端到端检查：用同一套代码连真实容器，自动回答卡片后打印条目 |

先跑单元测试，不需要容器：

```bash
pnpm test
```

再连真实容器做端到端检查，会花少量 token：

```bash
pnpm smoke
```

`pnpm smoke` 会新建一个 `smoke-<时间戳>` 会话：先让模型提问，再执行 bash（期间会遇到审批），最后打印每个条目。

调试界面时，可以用 `CIRCLE_DEV_DEBUG_PORT=9333 pnpm start` 打开 Chrome DevTools 远程调试端口。
