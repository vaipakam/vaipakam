// ConnectKit creates a wagmi config during module evaluation. Browsers can
// deny access to storage in a cross-site Safe frame before React mounts.
function start() {
  const root = document.getElementById('root')!
  try {
    window.localStorage.getItem('theme')
  } catch {
    root.textContent = 'Browser storage is blocked. Allow site storage for this app and reload to connect your wallet.'
    return
  }
  import('./main.tsx').catch(() => {
    root.textContent = 'Could not load Vaipakam. Reload the page to try again.'
  })
}

start()
