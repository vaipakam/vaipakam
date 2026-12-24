import { Clock3 } from 'lucide-react'
import { instantText } from './instantCopy.ts'
import { DisplayLanguage } from './displayContext.ts'
import { useContext, useEffect, useState } from 'react'
import { localTime, remaining } from './waitTime.ts'

export function UnlockTime({ at }: { at: bigint }) {
  const locale=useContext(DisplayLanguage)
  const t=instantText(locale)
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [at])
  const seconds=Math.ceil(Number(at)-now/1000)
  const relative=new Intl.RelativeTimeFormat(locale)
  return (
    <span className="unlockTime">
      <strong>
        <Clock3 size={15} aria-hidden /> {t('Earliest access')}
      </strong>
      <time dateTime={new Date(Number(at) * 1000).toISOString()}>{localTime(at,locale)}</time>
      <span>{locale==='en'? remaining(at, now) : seconds<=0 ? t('Recheck') :
        t('Estimated wait')+' · '+(seconds<60 ? relative.format(seconds,'second') : relative.format(Math.ceil(seconds/60),'minute'))}</span>
    </span>
  )
}
