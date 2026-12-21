import { createRoot } from 'react-dom/client'
import { App } from './App'
import { pairOnLaunch } from './serviceRequests'
import './styles.css'

// A failed connection must never lock the user out of local editing.
void pairOnLaunch().catch(() => {
  window.alert('暂未连接生图后台，仍可编辑画布。请检查启动终端的提示，或在「设置 → 本地代理」重新配对。')
}).finally(() => createRoot(document.getElementById('root')!).render(<App />))
