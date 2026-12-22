import { Help } from './help/Guide.tsx'
import { ChevronDown, Hash, type LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import { parse } from './model.ts'

export function PanelHeading({ icon: Icon, title, count }: { icon: LucideIcon; title: string; count?: number }) {
  return (
    <summary>
      <span className="panelIcon">
        <Icon size={18} aria-hidden />
      </span>
      <strong>{title}</strong>
      {count !== undefined && <span className="alertCount">{count}</span>}
      <ChevronDown className="panelArrow" size={18} aria-hidden />
    </summary>
  )
}

export function NumberLookup({
  icon,
  title,
  topic,
  help,
  label,
  value,
  change,
  submit,
  action,
  children,
}: {
  icon: LucideIcon
  title: string
  topic: import('./help/topics.ts').Topic
  help: string
  label: string
  value: string
  change: (value: string) => void
  submit: () => void
  action: string
  children: ReactNode
}) {
  const valid = !!parse(value, 0)
  return (
    <details className="panel portfolioPanel">
      <PanelHeading icon={icon} title={title} />
      <div className="lookupBody">
        <p>{help}<Help topic={topic}/></p>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            if (valid) submit()
          }}
        >
          <label className="input">
            <Hash size={16} aria-hidden />
            <input
              inputMode="numeric"
              aria-label={label}
              placeholder={label}
              value={value}
              onChange={(e) => change(e.target.value)}
            />
          </label>
          <button className="primary" disabled={!valid}>
            {action}
          </button>
        </form>
        {children}
      </div>
    </details>
  )
}
