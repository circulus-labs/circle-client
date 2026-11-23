# Circle 桌面端

Electron 写的 Circle 桌面客户端。只和 circle-gateway 说话（客户端协议 v1），连接、历史缓存、发件箱和设备凭证都交给 [`@circle/client-core`](../core)。

和 [dev-desktop](../dev-desktop/README.md) 的区别：dev-desktop 直连 agent 容器，是测试工具；这里连网关，走设置码配对、多端同步、离线排队，是正式客户端的第一版。

## 现在能做什么

- 首次打开：填服务器地址（会先检查是不是 Circle 服务器）、设置码、设备名，配对后进入对话；"登录 Circle" 是给以后的 Circle 云留的，还不能用
- 一条持续的对话：发消息、看回复（Markdown）、看工具调用（点开能看参数和输出）、展开模型的思考过程
- 附件：输入框左边的 + 选文件，或者把文件拖进窗口、在输入框里粘贴（比如截图）。文件一加进来就上传，输入框上方显示缩略图（图片）或文件图标，右上角的 × 移除，上传失败的点一下重试；全部传完才能发送。每个最大 20 MB，一条消息最多 10 个。发出去的消息里，图片点开看大图，文件点一下保存到电脑。PNG / JPEG / WebP / GIF 作为图片交给模型，其他文件存进 agent 的工作区让它自己读（见 circle-docs/architecture.md「附件怎么到 agent」）
- 卡片：提问卡片（单选点一下就提交，多选、多问题、自由填写、跳过）和审批卡片（显示要批准的命令，拒绝 / 允许这一次；发邮件和存草稿的审批卡片直接显示收件人、抄送、主题和正文；整理和删除邮件的卡片用一句话说清楚动哪几封，比如"移到垃圾箱：「…」"）；任何一台设备回答后，其他设备上的卡片一起关闭
- 停止：agent 在工作时输入框旁边有停止按钮，网关会重启 dsh，对话不丢
- 断线：顶部状态显示重连倒计时，可以"立即重连"；断网或 agent 离线时发的消息先排队，连上后按顺序送达；电脑睡醒后自动重连
- 窗口不在前台时，新卡片和回复会发系统通知，程序坞图标显示待处理卡片数
- 设置（左侧导航）：
  - 通用：服务器地址、服务器 id、版本、这台设备
  - 连接器：搜索框，"你的连接器"（已连接或授权失效的，⋯ 菜单里权限和设置、重新连接或换个账号连接、断开）和"可以连接"两列列表。点"连接"在系统浏览器里打开授权页，同意后这里自动变成已连接（每 2 秒查一次，10 分钟内有效）。点开一个连接器进入它的页面：账号和连接状态，"读取权限"和"写入和删除权限"两组，每个工具一个下拉框（允许 / 先问我 / 不允许），改了立即生效。现在只有 Gmail，网关要先配好 Google 的 OAuth 应用（见 circle-gateway README 的「连接 Gmail」）
  - 权限：说明 agent 跑在自动审查模式下，哪些事直接做、哪些先问你、发邮件总要问你、哪些不会做（只读展示）
  - 设备：已连接的设备（可以移除别的设备）
  - 退出：退出这台设备（服务器上同时吊销）

## 运行

需要 Node.js 24.9 或更高、pnpm 10，以及一个跑起来的自部署服务器（见 [circle-gateway 的 README](../../circle-gateway/README.md)：`docker compose up -d --build`）。

core 通过本地链接用 circle-gateway 里的 `@circle/protocol`，所以先构建它：

```bash
cd ../../circle-gateway && pnpm install && pnpm build
```

再装 core 和桌面端：

```bash
cd ../circle-client/core && pnpm install && pnpm build
```

```bash
cd ../desktop && pnpm install && pnpm start
```

`pnpm start` 会先构建（`scripts/build.mjs`：打包主进程、拷贝页面用的库）再打开窗口。

## 打包和发布

本地打安装包（产物在 `release/`）：

```bash
pnpm dist                          # 当前系统的全部目标
pnpm exec electron-builder --mac dmg --arm64 --publish never   # 只打一种
```

| 系统 | 产物 | 签名 |
|---|---|---|
| macOS | `Circle-<版本>-mac-arm64.dmg`、`-mac-x64.dmg` | ad-hoc，没有公证 |
| Windows | `Circle-<版本>-win-x64.exe`（NSIS，可选安装位置） | 没签 |
| Linux | `Circle-<版本>-linux-x86_64.AppImage` | — |

安装包里只有 `dist/main.js`、`dist/renderer/`、`src/preload.cjs` 和 `package.json`，没有 `node_modules`。图标在 `build/icon.png`（1024×1024，electron-builder 自动转成各平台格式）。

**自动发布**：`.github/workflows/release-desktop.yml`。每次 main 上有 `desktop/`、`core/` 或这个文件的改动（也就是 dev 合并进 main 时），在 macOS、Windows、Linux 三台 runner 上打包，然后建一个 GitHub Release，tag 是 `desktop-v<主版本.次版本>.<运行序号>`（主次版本取自 `package.json`，比如 `desktop-v0.1.7`），说明里自动列出上次发布以来合并的 PR。也可以在 Actions 页面手动运行。

CI 要能读 circle-gateway（core 依赖它的 `@circle/protocol`）：在 circle-client 的 Settings → Secrets and variables → Actions 里加 `CIRCLE_GATEWAY_READ_TOKEN`，值是一个只对 `circulus-labs/circle-gateway` 有 Contents 只读权限的 fine-grained token。

**第一次打开没签名的安装包**：
- macOS：打开时提示无法验证开发者，到「系统设置 → 隐私与安全性」里点「仍要打开」；如果提示"已损坏"，运行 `xattr -cr /Applications/Circle.app`
- Windows：SmartScreen 提示时点「更多信息 → 仍要运行」

### 首次连接

服务器地址默认是 `http://127.0.0.1:8080`。设置码在服务器上生成，一次性、有有效期：

```bash
docker compose exec gateway circle-gateway setup-code
```

（在 circle-gateway 目录里运行。网关第一次启动、还没有任何设备时，也会把设置码打印在 `docker compose logs gateway` 里。）

## 开发

| 环境变量 | 作用 |
|---|---|
| `CIRCLE_PROFILE=dev` | 换一份独立的数据目录（`Circle-dev`），不碰日常用的那份 |
| `CIRCLE_GATEWAY=http://…` | 首次连接时预填的服务器地址 |
| `CIRCLE_DEBUG_PORT=9339` | 打开 Chrome DevTools 远程调试端口，方便自动化测试 |

改页面时另开一个终端跑 `pnpm watch`（Vite 改一次构建一次），在窗口里按 Cmd+R 刷新；改了 `src/` 要重新 `pnpm start`。`pnpm test` 只做类型检查（主进程和页面各一份 tsconfig），行为测试在 core 里（`cd ../core && pnpm test`，用假 agent，不花 token）。

### 结构

| 路径 | 内容 |
|---|---|
| `scripts/build.mjs` | 构建：esbuild 把主进程连同 core、protocol、ws 打成 `dist/main.js`，Vite 把页面打成 `dist/renderer/` |
| `build/icon.png` | 应用图标 |
| `src/main.ts` | 主进程：运行 core、IPC、系统通知、程序坞角标、睡醒重连；连接器授权页用 `shell.openExternal` 打开（只放行 https） |
| `src/storage.ts` | core 的存储适配器：配置和历史缓存写 JSON 文件，设备凭证用 `safeStorage` 加密（macOS 上是钥匙串） |
| `src/preload.cjs` | 页面和主进程之间唯一的桥；凭证和 Node API 不经过它 |
| `renderer/src/bridge.ts` | 页面和外壳之间的接口 `CircleBridge`（Electron 由 preload 提供 `window.circle`）和类型。换外壳只改这一层 |
| `renderer/src/App.tsx` | 根组件：同步外壳推来的状态（连接、绑定、对话），选择欢迎页或对话页 |
| `renderer/src/components/` | 对话页：`TopBar`（状态和重连倒计时）、`Conversation`（贴底滚动）、`items`（消息、工具、卡片、提示）、`Composer`（输入框和附件）、`Welcome`（首次配对） |
| `renderer/src/settings/` | 设置：通用、连接器（列表、详情、授权轮询）、权限、设备 |
| `renderer/src/attachments.tsx`、`format.ts`、`toasts.tsx`、`icons.tsx` | 附件缩略图缓存和看大图、文本格式化、提示、图标 |
| `renderer/styles/` | 样式，类名和 React 之前一样。`style.css` 最初拷自 dev-desktop，现在是"圆"的外观（圆形 / 胶囊按钮、悬浮的输入框），和 dev-desktop 已经分开 |

数据放在 `~/Library/Application Support/Circle`（macOS）：`config.json`（服务器绑定）、`cache/`（每个服务器一份对话缓存和发件箱）、`secrets/`（加密的设备凭证）。

## 已知限制

- 回复不是逐字出来的，而是一步一整段：dsh 的 SDK 协议没有逐 token 的流
- 安装包没有签名，第一次打开要手动放行（见「打包和发布」）；没有自动更新，新版本要去 Releases 下载
- 在 macOS 上本地打包时，如果装了 conda（miniforge），它带的 `codesign` 会排在系统的前面导致签名失败，用 `PATH=/usr/bin:$PATH pnpm dist`
- 只支持连接自部署服务器
- 附件要连着服务器才能添加（加进来就上传）；传完之后断网，消息照样排队
- 附件只能一个个文件加，不能直接拖文件夹
- 权限页只是说明，还不能改（connector 的工具权限在连接器页里改）；连接器授权完成靠轮询，不是推送；在一台设备上改了工具权限，另一台设备要重新打开连接器页才看得到
