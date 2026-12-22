// Read-only. Run on each systemd host, including a stopped standby.
// Never read keeper.env or print raw journal messages.
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

export function report(role, read, command) {
  if (!['primary','standby'].includes(role)) throw Error('Specify primary or standby')
  function sha(file) {
    const value = read('/opt/vaipakam-keeper/' + file)?.trim()
    return /^[0-9a-f]{40}$/.test(value ?? '') ? value : null
  }
  const unit = 'vaipakam-keeper'
  function property(name, key) {
    return command('systemctl', ['show', name, '--property=' + key, '--value'])?.trim()
  }
  const source = sha('current/SOURCE_COMMIT')
  const builtFrom = sha('current/BUILT_FROM')
  const kit = sha('kit-commit')
  const service = property(unit + '.service','ActiveState')
  const timer = property(unit + '-update.timer','ActiveState')
  const update = unit + '-update.service'
  const lastCheck = property(update,'ExecMainExitTimestamp')
  const lastResult = property(update,'Result')
  const result = {
    expectedRole: role, service, timer, source, builtFrom, kitMatches: !!source && source === kit,
    expectedServiceState: service === (role === 'primary' ? 'active' : 'inactive'),
    lastCheck: lastCheck || null, lastResult, lastScan: null, lastExecution: null, lastException: null,
  }
  const lines = command('journalctl',['-u',unit+'.service','--since','24 hours ago','-n','2000','--no-pager','-o','json','--output-fields=MESSAGE'])
  for (const line of (lines || '').split('\n')) {
    try {
      const row = JSON.parse(line)
      const msg = row.MESSAGE
      if (typeof msg !== 'string' || !msg.includes('[keeper] standingInstructions chain=84532 ')) continue
      const when = new Date(Number(row.__REALTIME_TIMESTAMP) / 1000).toISOString()
      if (/\bnamed=\d+/.test(msg)) result.lastScan = when
      if (/\bran=(payments|topUp):\d+\(/.test(msg)) result.lastExecution = when
      const reason = msg.match(/\b(held|declined|unread|refused|stopped)=/)
      if (msg.includes('standingInstructions chain=84532 failed:')) result.lastException = {when, category:'failed'}
      else if (reason) result.lastException = {when, category:reason[1]}
    } catch { /* A missing observation stays unknown. */ }
  }
  return result
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const safely = fn => (...args) => { try { return fn(...args) } catch { return null } }
  const data = report(process.argv[2], safely(file => readFileSync(file,'utf8')),
    safely((cmd,args) => execFileSync(cmd,args,{encoding:'utf8',timeout:10000,maxBuffer:8*1024*1024,stdio:['ignore','pipe','ignore']})))
  console.log(JSON.stringify(data,null,2))
}
