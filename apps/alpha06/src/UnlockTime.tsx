import { Clock3 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { localTime, remaining } from './waitTime.ts'

export function UnlockTime({ at }: { at: bigint }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [at])
  return (
    <span className="unlockTime">
      <strong>
        <Clock3 size={15} aria-hidden /> Earliest access
      </strong>
      <time dateTime={new Date(Number(at) * 1000).toISOString()}>{localTime(at)}</time>
      <span>{remaining(at, now)}</span>
    </span>
  )
}
