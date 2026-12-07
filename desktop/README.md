# Circle 桌面端

用 Tauri 2 写的 Circle 桌面客户端：界面是 React + TypeScript，原生的一层是 Rust。和 agent 容器里的 home 端到端加密地说话（客户端协议 v1，走中继），连接、加密通道、历史缓存、发件箱和设备凭证都交给 [`@circle/client-core`](../core)。选 Tauri 是为了以后做 iOS、Android 时复用同一套界面和外壳（Tauri 2 支持移动端），安装包也小（macOS 约 4 MB）。

## 运行

需要 Node.js 24.9 或更高、pnpm 10、Rust（`rustup` 装的 stable），以及跑起来的中继和 agent（见 [circle-gateway 的 README](../../circle-gateway/README.md#部署和运行)）。circle-gateway 和 circle-client 放在同一个目录下，用同一个分支（`main` 是发布过的版本，`dev` 是开发中的）。Linux 还要 WebKitGTK 等系统库，见 [Tauri 的说明](https://v2.tauri.app/start/prerequisites/)。

core 通过本地链接用 circle-gateway 里的 `@circle/protocol` 和 `@circle/e2e`，所以先按顺序构建：

```bash
cd ../../circle-gateway && pnpm install && pnpm build
cd ../circle-client/core && pnpm install && pnpm build
cd ../desktop && pnpm install && pnpm dev
```

`pnpm dev` 起 Vite 开发服务器并打开窗口；改了 `src/` 或 `styles/` 自动刷新，改了 `src-tauri/` 会自动重新编译。第一次编译 Rust 要一两分钟。

**macOS 上编译不过时**：
- 提示没有同意 Xcode 许可：在终端里运行 `sudo xcodebuild -license`；或者不用 Xcode，改用命令行工具：`export DEVELOPER_DIR=/Library/Developer/CommandLineTools`
- 装了 conda（miniforge）时，它带的 `ld`、`codesign` 会排在系统的前面导致链接或签名失败：`export PATH=/usr/bin:$PATH`

### 首次连接（端到端加密）

1. 拿配对码：在 circle-gateway 目录里运行下面的命令，复制从 `circle://` 开始到行尾的那一段。已经有配对过的设备时，在它的 设置 → 通用 → 添加设备 里生成。

```bash
docker compose -f compose.e2e.yaml logs agent | grep -E -A1 'fingerprint|Pair one'
```

2. 打开 Circle，选**端到端加密**，粘贴配对码，填这台设备的名字，点**配对并连接**。
3. 到 设置 → 通用，核对 **agent 指纹**和日志里的一致。不一致说明配对码被换过：移除这台设备，重新配对。

配对码是一次性的，等于钥匙，不要发到聊天里。设备私钥和连中继的凭证存在系统钥匙串。

**连 v1 网关**（没有端到端加密）：欢迎页选**连接自己部署的 Circle**，填地址（默认 `http://127.0.0.1:8080`）和设置码，见 [circle-gateway/docs/v1.md](../../circle-gateway/docs/v1.md)。

## 现在能做什么

- 首次打开：选**端到端加密**、粘贴配对码，配对后进入对话（也能用地址和设置码连 v1 网关）
- Circle 账号（circle-server）：欢迎页的第三个选项，和设置 → 通用里的"Circle 账号"。登录；注册分两步（邮箱、密码、邀请码 → 邮件里的 6 位验证码，可以重新获取）；退出账号、退出所有设备。账号服务器地址默认 `http://127.0.0.1:8000`，记住上次用的。refresh token 存在系统钥匙串，access token 只在内存里；刷新一次只发一个（circle-server 发现同一个 refresh token 用了两次会把这台设备登出）。**账号还不能用来连 agent**：要等网关的多租户模式（circle-docs/hosted.md 的 M2、M3），现在登录后照样用配对码连接，两者互不影响。逻辑在 core 的 `AccountClient`（`core/src/account.ts`）
- 密钥（设置 → 密钥）：保存网站登录给 agent 用，每条可以设自动使用或每次先问我；agent 缺登录时对话里弹“需要登录信息”卡片，可以只用这一次。只在端到端模式
- 浏览器面板：实时看 agent 的浏览器，只能看。只在端到端模式
- 一条持续的对话：发消息、看回复（Markdown）、看工具调用（点开能看参数和输出）、展开模型的思考过程
- 附件：输入框左边的 + 选文件，或者把文件拖进窗口、在输入框里粘贴（比如截图）。文件一加进来就上传，输入框上方显示缩略图或文件图标，× 移除，上传失败的点一下重试；全部传完才能发送。每个最大 20 MB，一条消息最多 10 个。发出去的消息里，图片点开看大图，文件点一下用保存对话框存到电脑。PNG / JPEG / WebP / GIF 作为图片交给模型，其他文件存进 agent 的工作区让它自己读
- 卡片：凭据卡片、提问卡片（单选点一下就提交，多选、多问题、自由填写、跳过）和审批卡片（显示要批准的命令；发邮件和存草稿直接显示收件人、主题和正文；整理和删除邮件用一句话说清楚动哪几封）；任何一台设备回答后，其他设备上的卡片一起关闭
- 停止：agent 在工作时输入框旁边有停止按钮，网关会重启 dsh，对话不丢
- 断线：顶部状态显示重连倒计时，可以"立即重连"；断网或 agent 离线时发的消息先排队，连上后按顺序送达；网络恢复、窗口回到前台时自动重连
- 窗口不在前台时，新卡片和回复会发系统通知，程序坞图标显示待处理卡片数；回复里的链接在系统浏览器里打开
- 侧边栏：左边一条窄栏（参考 Muse），每个面板一个按钮，设置在最下面；窗口窄到 640px 以下（以后的手机）变成底部浮着的玻璃标签栏。显示哪些面板由服务器 `GET /v1/info` 的 `features` 决定（`src/panels.tsx`），旧网关只有"对话"
- 日程（提醒事项）：和 agent 共用一份列表（存在 home，v1 是网关，agent 离线时也能看、能改）。每条可以不带日期、带某一天或带具体时间；按已过期 / 今天 / 明天 / 以后 / 没有日期分组，勾上的过一会儿收进"已完成"；点一条直接改标题、备注、日期时间，或删除。有过期的，侧边栏按钮上显示数字。带时间的到点时，对话里出现一条"提醒到点"（点它打开日程），agent 随后发消息提醒你；agent 不在线时客户端自己发系统通知
- 文献（论文阅读）：agent 的文献库（`@circle/dsh-papers`，镜像在网关上）。左边是论文、笔记、译文三组列表，顶上可以上传 PDF 或输入 arXiv 编号（都是发一条消息交给 agent 去加）；点一篇在右边打开原文，用 WebView 自带的 PDF 查看器显示，可以翻页、跳到第几页（对照回答里的 `[p.N]`）；"精读全文""找相关文献""存为笔记""翻译""提问"会往对话里发一条写好的请求并切到对话。笔记和译文渲染成 Markdown。为了在页面里显示 PDF，CSP 加了 `frame-src blob:`（只允许页面自己生成的 blob）
- 设置：通用（服务器、版本、这台设备、Circle 账号）、模型（供应商、模型和推理强度；各家 API key，只能写入、最多显示末 4 位；自定义端点，比如 Ollama 和代理。服务器保存，所有设备同步）、连接器（Gmail 的连接、断开、每个工具的权限）、插件（文献、日程等 agent 自带的插件：整体开关，每个工具的权限，和连接器一样分读取 / 写入和删除；插件要用的外部服务 key，比如文献的 OpenAlex，和模型的 key 一样只能写入、最多显示末 4 位；旧网关没有这一项时提示先更新）、权限（只读说明）、设备（可以移除别的设备）、退出

## 结构

```
desktop/
  index.html, vite.config.ts   页面入口，Vite 构建到 dist/
  src/
    bridge.ts                  界面和平台之间的接口 CircleBridge
    shell-common.ts            各外壳共用：在页面里跑 client-core，实现 CircleBridge；外壳只提供 Host（平台能力）
    shell.ts                   Tauri 外壳（桌面、iOS）的 Host
    web-shell.ts               网页版的 Host（见下面的网页版一节）
    App.tsx, components/, settings/, …   界面（只通过 bridge 的 api 做事）
  styles/                      样式（设计语言见 circle-docs/design.md）
  src-tauri/
    src/lib.rs                 原生命令：配置和历史缓存的 JSON 文件、系统钥匙串、保存对话框、角标
    src/debug.rs               只在 debug 构建里：给自动化测试用的 eval 接口
    plugins/glass/             iOS 的原生 Liquid Glass 标签栏（Swift，见下面的 iOS 一节）
    gen/apple/                 iOS 的 Xcode 工程
    capabilities/              页面能用哪些原生能力（default.json 所有平台，mobile.json 手机）
    tauri.conf.json, icons/    窗口、安全策略、打包、图标
```

- **core 跑在页面里**。它需要的平台能力（`Platform`）在 Tauri 版里由 `shell.ts` 提供：HTTP 用 Tauri 的 http 插件、WebSocket 用 websocket 插件，请求都从 Rust 发出，所以没有 CORS 和混合内容的限制，WebSocket 也能像其他原生客户端一样带 `Authorization: Bearer`；配置和历史缓存是应用数据目录下的 JSON 文件；设备凭证存在系统钥匙串（macOS / iOS Keychain、Windows 凭据管理器、Linux Secret Service）。
- **界面只认 `CircleBridge`**。组件从 `bridge.ts` 拿 `api`，不直接碰 Tauri 或 core。CircleBridge 本身在 `shell-common.ts` 里只写一份，Tauri 版和网页版各自只提供一个 `Host`（存储、凭证、socket、通知、角标、打开链接、保存文件，以及可选的自带 agent、扫码、原生对话框）。
- **和 Electron 版相比的取舍**：设备凭证现在会进到页面的内存里（core 在页面里跑）。页面只加载打包进去的代码，CSP 不允许外部脚本，回复里的 Markdown 经过 DOMPurify，链接都交给系统浏览器打开。
- 数据目录：macOS 是 `~/Library/Application Support/com.circulus.circle`（`kv/` 是配置，`cache/` 是对话缓存）；钥匙串里的条目叫 `Circle`。从 Electron 版换过来要重新配对一次。

## 开发

| 环境变量 | 作用 |
|---|---|
| `CIRCLE_PROFILE=dev` | 换一份独立的数据目录和钥匙串条目，不碰日常用的那份 |
| `CIRCLE_GATEWAY=http://…` | 首次连接 v1 时预填的服务器地址 |
| `CIRCLE_DEBUG_EVAL_PORT=9440` | 只在 debug 构建里：在本机这个端口上接收一段 JavaScript，在窗口里执行并返回 JSON 结果，用来做自动化测试（WKWebView 没有 DevTools 远程协议）。发布版里没有这段代码 |

`pnpm test` 做类型检查；行为测试在 core 里（`cd ../core && pnpm test`，用假 agent，不花 token）。desktop 用的是构建出来的 `@circle/client-core`，所以要先在 `../core` 里 `pnpm build`（core 改了也要重新 build），否则类型检查会报找不到 `@circle/client-core`。

## 打包和发布

```bash
pnpm dist        # 当前系统的安装包，在 src-tauri/target/release/bundle/
```

| 系统 | 产物 | 签名 |
|---|---|---|
| macOS | `Circle_<版本>_aarch64.dmg`、`_x64.dmg` | ad-hoc，没有公证 |
| Windows | `Circle_<版本>_x64-setup.exe`（NSIS，装在当前用户下） | 没签 |
| Linux | `.AppImage`、`.deb` | — |

**版本号**：写在 `desktop/package.json`，用语义化版本（SemVer）`主版本.次版本.修订号-预发布`。`0.x` 表示还不稳定；`-beta.1`、`-beta.2` 是同一个版本的测试版，正式版去掉后缀，顺序是 `0.1.0-beta.1` < `0.1.0-beta.2` < `0.1.0` < `0.1.1`（修 bug）< `0.2.0`（加功能）。一个版本号只发布一次。`tauri.conf.json` 和 iOS 工程里保持纯数字（iOS 不认后缀），打包发布时再传进去：

```bash
pnpm tauri build --bundles dmg --config "{\"version\":\"$(node -p "require('./package.json').version")\"}"
```

**发布**：先改 `package.json` 的版本号，合进 main，然后在 Actions 页面手动运行 `.github/workflows/release-desktop.yml`（Release desktop）。它在 macOS（arm64、x64）、Windows、Linux 上打包，建一个 GitHub Release，tag 是 `desktop-v<版本>`，有后缀的标成预发布。合并进 main 不会自动发布。**这个流程还没有在 GitHub 上跑过**，要先加下面的密钥；`0.1.0-beta.1` 是在本机打包、手动发布的，只有 macOS arm64。

CI 要能读 circle-gateway（core 依赖它的 `@circle/protocol` 和 `@circle/e2e`）：在 circle-client 的 Settings → Secrets and variables → Actions 里加 `CIRCLE_GATEWAY_READ_TOKEN`，值是一个只对 `circulus-labs/circle-gateway` 有 Contents 只读权限的 fine-grained token。

**第一次打开没签名的安装包**：
- macOS：打开时提示无法验证开发者，到「系统设置 → 隐私与安全性」里点「仍要打开」；如果提示"已损坏"，运行 `xattr -cr /Applications/Circle.app`
- Windows：SmartScreen 提示时点「更多信息 → 仍要运行」

## iOS

同一个工程出 iOS 版（2026-11-23 起，还在做）。Xcode 工程在 `src-tauri/gen/apple`（`tauri ios init` 生成，进了 git），Rust 一侧和桌面共用 `src-tauri/src/lib.rs`。

- **和桌面端一样的**：React 界面、`shell.ts`、client-core、HTTP / WebSocket 插件、配置和缓存的 JSON 文件。设备凭证存在 iOS 钥匙串（同一个 `keyring` crate）
- **Liquid Glass 标签栏是原生的**：`src-tauri/plugins/glass` 是个小 Tauri 插件，用 SwiftUI 的 `glassEffect`（iOS 26；更早的系统退回毛玻璃材质）在 WKWebView 上面画标签栏，所以它能真正折射下面滚过的对话。页面通过 `CircleBridge.nativeTabs` 把面板列表交给它，点了哪个再通过 `select` 事件告诉页面；调用失败时页面照旧显示 CSS 标签栏
- **去掉了键盘上方的 ∧ ∨ ✓ 工具条**：那是 WebKit 给网页表单准备的，聊天 app 用不上（点输入框、打字、点发送就行），接实体键盘时它还会单独停在屏幕底部压住标签栏。也在 glass 插件里做：把 WebKit 内容视图换成一个 `inputAccessoryView` 返回 nil 的子类。没有 ✓ 以后，在对话区域点一下或滑一下就收起键盘（`Conversation.tsx`，只对触屏、只对输入框生效），和「信息」一样
- **页面里的 iOS 适配**（`styles/app.css` 末尾，`body[data-platform='ios']`）：铺满全屏、避开安全区（`viewport-fit=cover`）；顶栏去掉，logo 和连接状态变成浮在内容上的玻璃按钮；输入框是半透明毛玻璃；触屏上隐藏快捷键提示；输入框字号 16px（小于 16px 时 iOS 聚焦会放大页面）；设置是从底部滑上来的面板，打开弹窗（设置、看图）时原生标签栏会淡出让开；屏幕键盘弹出时，页面缩到键盘上方的可见区域（`src/keyboard.ts`），输入框贴着键盘，不再留出标签栏的位置，整页也不会被 WebKit 往上推，最新的消息停在输入框上方。网页里的这些只能是毛玻璃（CSS 做不了折射），只有原生画的部分才是真 Liquid Glass
- **还没做**：主屏角标和推送（APNs）、下滑关闭设置面板的手势、保存附件（iOS 上的保存对话框还没试）、iPad 布局、真机签名（要 Apple Developer 团队，`bundle.iOS.developmentTeam`）

**运行**：需要 Xcode、Rust 的 iOS target（`rustup target add aarch64-apple-ios aarch64-apple-ios-sim`）、和 Xcode SDK 同版本的 iOS 模拟器（Xcode → Settings → Components，或 `xcodebuild -downloadPlatform iOS`），然后

```bash
pnpm tauri ios dev            # 起 Vite，在模拟器里打开，改界面自动刷新；可以带设备名，如 "iPhone 18 Pro"
pnpm tauri ios build          # 打包（真机要先配签名团队）
```

模拟器和 Mac 共用回环地址，所以中继的 `http://127.0.0.1:8090`（写在配对码里）照样能连；v1 填 `http://127.0.0.1:8080`。`CIRCLE_DEBUG_EVAL_PORT` 要加 `SIMCTL_CHILD_` 前缀才能传进模拟器里的 app，`SIMCTL_CHILD_CIRCLE_DEBUG_EVAL_PORT=9440 pnpm tauri ios dev` 和 `xcrun simctl launch` 都认。

## 网页版

同一套界面在浏览器里跑，不用 Tauri，也可以在手机上「添加到主屏幕」当 app 用（2026-12 起，还在做）。入口还是 `src/main.tsx`，`vite --mode web` 时换成 `src/web-shell.ts`。

```bash
pnpm web          # 开发服务器，http://localhost:5174
pnpm web:build    # 构建到 dist-web/，任何静态文件服务器都能托管
```

- **存储**：配置、历史缓存、设备凭证都在 IndexedDB（库名 `circle`）。设备凭证（里面有端到端的设备私钥）用 WebCrypto 生成的不可导出 AES-GCM 密钥加密后再存，库里没有明文；但它比不上系统钥匙串：同一个源上跑的脚本都能让浏览器解密，浏览器也可能清掉网站数据（Safari 几周不访问会清），那样就要重新配对
- **必须是安全上下文**：WebCrypto 只在 https（或本机的 `http://localhost`）下可用。用普通 http 从别的机器打开时，页面拒绝配对并提示改用 https，不会把凭证明文存下来
- **连接**：端到端模式直接用浏览器的 WebSocket，不需要别的。v1 网关的设备凭证放在 WebSocket 子协议里（`circle.v1`, `circle.auth.<token>`，浏览器不能自定义请求头），网关的 HTTP API 要允许页面的源（CORS）。**部署时注意**：放在反向代理后面时，有的代理会把 `Sec-WebSocket-Protocol` 请求头记进访问日志，等于把 v1 的设备凭证写进了日志，要在代理里关掉这个头的日志（端到端模式下子协议里没有凭证）
- **扫码配对**：手机和平板上用浏览器的相机扫配对二维码（`src/web-scanner.ts`）；有 `BarcodeDetector` 的浏览器（Android Chrome）用它解码，Safari 没有，就按需加载 jsQR。电脑浏览器不显示扫码，粘贴配对码
- **通知（Web Push）**：设置 → 通知 里点「开启通知」，浏览器这时才问权限（启动时从不问），然后把推送订阅登记到网关。之后到点的目标和值得看的邮件由网关经浏览器厂商的推送服务送来，`public/sw.js` 显示成系统通知，网页关着也行（浏览器本身要开着；Chrome 关掉窗口后默认还在后台）。iPhone / iPad 只有「添加到主屏幕」的网页 app 能收（iOS 16.4+），主屏幕 app 的数据和 Safari 不互通，要在那里重新配对。实现在 `src/web-push.ts`，接口见 circle-docs/architecture.md 的「系统通知」
- **PWA**：`public/` 里的 `manifest.webmanifest`（`display: standalone`）、图标和 `sw.js` 只进网页版（`vite.config.ts` 在 web 模式下才带上它们和 `<link rel="manifest">`）。service worker 只管通知，不缓存页面
- **和 Tauri 版的差别**：没有自带的 agent 和原生对话框（用浏览器自己的）；页面开着时的通知也走 service worker（Android Chrome 只认这种）；角标用 `setAppBadge`，不支持时改页面标题；附件通过下载保存；回复里的链接在新标签页打开
- **还没做**：离线缓存、手机布局的细调、Safari / iPhone / Android 上的测试（Web Push 只在桌面 Chrome 上实测过）

## 已知限制

- 回复不是逐字出来的，而是一步一整段：dsh 的 SDK 协议没有逐 token 的流
- 安装包没有签名，第一次打开要手动放行；没有自动更新，新版本要去 Releases 下载
- 只支持连接自部署的中继（或 v1 网关）
- 端到端模式下没有 Gmail 授权
- 附件要连着 agent 才能添加（加进来就上传）；不能直接拖文件夹
- 点通知只会弹出通知本身，不会自动把窗口切到前台（桌面端的通知插件不支持点击回调）
- iOS 还在做（见上面的 iOS 一节），Android 还没开始；手机休眠时的推送（APNs / FCM）也要等移动端
- 日程的修改要连着服务器（离线时只能看）；还没有日历视图和重复提醒
- 权限页只是说明，还不能改；连接器授权完成靠轮询，不是推送
