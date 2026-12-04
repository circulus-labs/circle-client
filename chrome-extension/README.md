# Circle Chrome 扩展（我的 Chrome）

让 Circle 的 agent 在你自己的 Chrome 里、一个单独的「Circle」窗口中打开网页、看页面、点击和输入。设计见 [circle-docs/chrome-extension.md](../../circle-docs/chrome-extension.md)。

```
Chrome 标签页 ⇄ chrome.debugger ⇄ 扩展（src/relay.js）⇄ native messaging ⇄ Circle.app ⇄ agent 的 home ⇄ browserd
```

- 扩展只转发 Chrome DevTools 协议，并在这里卡住权限（`src/policy.js`）：只附加 Circle 窗口里的标签页，拒绝 cookie、其他标签页、`Browser.close` 和非 http(s) 地址。
- 快照、点击、写操作规则都在 browserd（circle-agent）里，和 agent 自己的浏览器是同一套。
- 扩展 id 由 `manifest.json` 里的公钥固定为 `cbhbclhopncdokmjakphflaojpiilaho`（native host 清单靠它认扩展）。私钥不在仓库里。

## 开发时试用

1. 用这个分支构建并打开 Circle.app（它启动时会把 native host 登记到 `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/top.circulus.chrome_host.json`）。
2. Chrome 打开 `chrome://extensions`，打开「开发者模式」，「加载已解压的扩展程序」选这个文件夹。
3. Circle 里 设置 → 浏览器 → 选「我的 Chrome」。扩展一分钟内自动连上，或点工具栏上的 Circle 图标。

注意：Chrome 启动 native host 时，host 的可执行文件如果在「桌面」「文稿」这类受保护的文件夹里（比如直接用 `target/debug/circle-desktop`），macOS 会先弹窗问 Chrome 能不能访问那个文件夹，没人点之前连接一直卡住。装在 /Applications 的 Circle.app 没有这个问题。

## 测试

```bash
pnpm test
```

用假的 Chrome API 测 `relay.js` 和 `policy.js`。用真的 Chrome 跑通整条链路的测试在 circle-agent 的 `browserd/test/chrome.test.js`。
