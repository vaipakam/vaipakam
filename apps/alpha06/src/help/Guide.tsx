import { useGuide } from './useGuide.ts'
import { marketText } from './marketText.ts'
import { article, timingRows } from './navigation.ts'
import { useDisplayText } from '../displayContext.ts'
import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ExternalLink, Info, Search, X } from 'lucide-react'
import { terms, results, sections, related } from './navigation.ts'
import { topicIds, type Topic } from './topics.ts'

function Intro({ id }: { id: Topic }) {
  const { language } = useGuide()
  if (id !== 'borrowing/timing') return <p>{article(id, language).brief}</p>
  return <dl className="timingRows">{timingRows(language).map(([label, description]) =>
    <div key={label}><dt>{label}</dt><dd>{description}</dd></div>)}</dl>
}

function Article({ id, panel }: {id: Topic; panel?: boolean}) {
  const { language: locale } = useGuide()
  const {title, detail, language} = article(id, locale)
  const m = marketText(language)
  return <article className="guideArticle" lang={language} dir={language === 'ar' ? 'rtl' : 'ltr'}>
    <div className="guideBody">
    <h2>{title}</h2><Intro id={id}/>
    <h3>{m(id === 'borrowing/timing' ? 'example' : 'how')}</h3>
    {detail.split('\n').map(line => <p key={line}>{line.split(/(@[A-Za-z0-9_]+)/).map((part, i) =>
      part.startsWith('@') ? <bdi key={i} dir="ltr">{part}</bdi> : part)}</p>)}
    </div>
    {!panel && <aside>
      <h3>{m('related')}</h3>
      <div className="guideLinks">{related(id).map(key=>
        <a key={key} href={'#/guide/'+key} lang={article(key,locale).language}>{article(key,locale).title}<span aria-hidden>{locale === 'ar' ? '←' : '→'}</span></a>)}</div>
    </aside>}
    {panel && <a href={'#/guide/' + id} target="_blank" rel="noreferrer">{m('open')} <ExternalLink size={15} aria-hidden/></a>}
  </article>
}

export function Guide({ path }: {path: string}) {
  const t = useDisplayText()
  const [query, search] = useState('')
  const found = topicIds.find(id => id === path)
  const { language, copy } = useGuide()
  const rtl = language === 'ar'
  const rows = results(query, language)
  const heading = useRef<HTMLHeadingElement>(null)
  useLayoutEffect(() => { heading.current?.focus({preventScroll:true}) }, [path])
  const definitions = terms(query, language)
  return <section className="userGuide">
    <a href={path ? '#/guide' : '#/home'}>{rtl ? '→' : '←'} {t(path ? 'All topics' : 'Home')}</a>
    <h1 ref={heading} tabIndex={-1}>{t('User guide')}</h1>
    {found ? <div className="panel pad"><Article id={found}/></div> : <>
      {path && <p role="status">{copy?.unavailable ?? 'Topic unavailable. Browse or search the guide.'}</p>}
      <label className="guideQuery">
        <span><Search aria-hidden />{t('Search the guide')}</span>
        <input type="search" value={query} onChange={e=>search(e.target.value)}/>
      </label>
      {!rows.length && <p role="status">{copy?.empty ?? 'No topics found. Try a different search.'}</p>}
      {definitions.length > 0 && <details lang={copy ? language : 'en'} dir={copy && rtl ? 'rtl' : 'ltr'} className="panel pad">
        <summary>{t('Glossary')} · {definitions.length}</summary>
        <dl>{definitions.map(([key,name,description])=>
          <div key={key}><dt><strong>{name}</strong></dt><dd>{description}</dd></div>)}</dl>
      </details>}
      {Object.entries(copy?.sections ?? sections).map(([section,label])=>{
        const matches = rows.filter(id=>id.startsWith(section+'/'))
        return matches.length ? <section lang={copy ? language : 'en'} dir={copy && rtl ? 'rtl' : 'ltr'} key={section} className="section">
          <h2>{label}</h2>
          <div className="guideGrid">{matches.map(id=><a className="panel pad" key={id} href={'#/guide/'+id}>
            <h3 lang={article(id,language).language}><span>{article(id,language).title}</span><span aria-hidden>{rtl ? '←' : '→'}</span></h3>
          </a>)}</div>
        </section> : null
      })}
    </>}
  </section>
}

export function Help({ topic }: {topic: Topic}) {
  const trigger = useRef<HTMLButtonElement>(null)
  const ref = useRef<HTMLDialogElement>(null)
  const [view, set] = useState<'brief'|'article'>()
  const { language: selected } = useGuide()
  const { title, language } = article(topic, selected)
  const m = marketText(language)
  const t = useDisplayText()
  useLayoutEffect(()=>{
    if (!view) return
    const panel = ref.current!
    const anchor = trigger.current!
    const rows = panel.querySelector<HTMLElement>(':scope > .timingRows')
    const position = () => {
      if (rows) rows.tabIndex = rows.scrollHeight > rows.clientHeight ? 0 : -1
      if (view === 'article' || window.innerWidth < 700) {
        panel.style.removeProperty('left')
        panel.style.removeProperty('top')
        return
      }
      const rect = anchor.getBoundingClientRect()
      const below = rect.bottom + 8
      panel.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - panel.offsetWidth - 12)) + 'px'
      const maxTop = window.innerHeight - panel.offsetHeight - 8
      const preferred = below <= maxTop ? below : rect.top - panel.offsetHeight - 8
      panel.style.top = Math.max(8, Math.min(maxTop, preferred)) + 'px'
    }
    panel.showModal()
    panel.scrollTop = 0
    position()
    const resize = new ResizeObserver(position)
    resize.observe(panel)
    if (rows) resize.observe(rows)
    window.addEventListener('resize',position)
    return ()=>{resize.disconnect();window.removeEventListener('resize',position);panel.close();anchor.focus({preventScroll:true})}
  },[view, language])
  return <>
    <button ref={trigger} type="button" className="topicInfo" aria-label={m('about')+' '+title} aria-haspopup="dialog" onClick={e=>{e.stopPropagation();set('brief')}}><Info size={17} aria-hidden/></button>
    {view && createPortal(<dialog lang={language} dir={language === 'ar' ? 'rtl' : 'ltr'} ref={ref} className={'guidePanel '+view} aria-label={title}
      onCancel={e=>{e.preventDefault();e.stopPropagation();set(undefined)}} onClick={e=>{
        e.stopPropagation()
        const r=e.currentTarget.getBoundingClientRect()
        if (e.target===e.currentTarget && (e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)) set(undefined)
      }}>
      <div className="between"><strong>{view==='brief'?title:t('User guide')}</strong>
        <button type="button" className="icon" aria-label={m('close')} onClick={()=>set(undefined)}><X/></button></div>
      {view==='brief'? <><Intro id={topic}/><button type="button" onClick={()=>set('article')}>{m('how')} {language === 'ar' ? '←' : '→'}</button></> :
        <><Article id={topic} panel/><button type="button" onClick={()=>set(undefined)}>{m('back')}</button></>}
    </dialog>,document.querySelector('.app')!)}
  </>
}
