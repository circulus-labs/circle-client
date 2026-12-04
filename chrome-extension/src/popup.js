const state = document.getElementById('state')
const detail = document.getElementById('detail')
const toggle = document.getElementById('toggle')

function show(status) {
  const on = status?.state === 'connected'
  state.textContent = on ? '已连接：Circle 可以在单独的「Circle」窗口里使用这个 Chrome。' : status?.state === 'connecting' ? '正在连接 Circle…' : '未连接'
  detail.textContent = on ? '它看不到你的其他标签页，也读不到 cookie 和密码。' : status?.error ?? '在 Circle 桌面 App 的设置里打开「我的 Chrome」。'
  toggle.hidden = status?.state === 'connecting'
  toggle.textContent = on ? '断开' : '连接'
}

toggle.addEventListener('click', async () => {
  const on = toggle.textContent === '断开'
  show(await chrome.runtime.sendMessage({ type: on ? 'disconnect' : 'connect' }))
})

show(await chrome.runtime.sendMessage({ type: 'status' }))
chrome.storage.session.onChanged.addListener(changes => changes.status && show(changes.status.newValue))
