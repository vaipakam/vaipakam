import { useDisplayText } from '../displayContext.ts'
import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Info, X } from 'lucide-react'
import { terms, results, sections, related } from './navigation.ts'
import { topics, topicIds, type Topic } from './topics.ts'

function Article({ id, panel }: {id: Topic; panel?: boolean}) {
  const [title, brief, instructions] = topics[id]
  return <article className="guideArticle" lang="en" dir="ltr">
    <h2>{title}</h2><p>{brief}</p>
    <h3>How it works</h3><p>{instructions}</p>
    {!panel && <>
      <h3>Related topics</h3>
      <div className="guideLinks">{related(id).map(key=>
        <a key={key} href={'#/guide/'+key}>{topics[key][0]}</a>)}</div>
    </>}
    {panel && <a href={'#/guide/' + id} target="_blank" rel="noreferrer">Open topic in a new tab →</a>}
  </article>
}

export function Guide({ path }: {path: string}) {
  const t = useDisplayText()
  const [query, search] = useState('')
  const found = topicIds.find(id => id === path)
  const rows = results(query)
  const heading = useRef<HTMLHeadingElement>(null)
  useLayoutEffect(() => { heading.current?.focus({preventScroll:true}) }, [path])
  const definitions = terms(query)
  return <section className="userGuide">
    <a href={path ? '#/guide' : '#/home'}>← {t(path ? 'All topics' : 'Home')}</a>
    <h1 ref={heading} tabIndex={-1}>{t('User guide')}</h1>
    {found ? <div className="panel pad"><Article id={found}/></div> : <>
      {path && <p role="status">Topic unavailable. Browse or search the guide.</p>}
      <input type="search" aria-label={t('Search the guide')} placeholder={t('Search the guide')} value={query} onChange={e=>search(e.target.value)}/>
      {!rows.length && <p role="status">No topics found. Try a different search.</p>}
      {definitions.length > 0 && <details lang="en" dir="ltr" className="panel pad">
        <summary>Glossary · {definitions.length}</summary>
        <dl>{definitions.map(([key,name,description])=>
          <div key={key}><dt><strong>{name}</strong></dt><dd>{description}</dd></div>)}</dl>
      </details>}
      {Object.entries(sections).map(([section,label])=>{
        const matches = rows.filter(id=>id.startsWith(section+'/'))
        return matches.length ? <section lang="en" dir="ltr" key={section} className="section">
          <h2>{label}</h2>
          <div className="guideGrid">{matches.map(id=><a className="panel pad" key={id} href={'#/guide/'+id}>
            <h3>{topics[id][0]}<span aria-hidden>→</span></h3>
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
  const [title, brief] = topics[topic]
  useLayoutEffect(()=>{
    if (!view) return
    const panel = ref.current!
    const anchor = trigger.current!
    const position = () => {
      if (view === 'article' || window.innerWidth < 700) {
        panel.style.removeProperty('left')
        panel.style.removeProperty('top')
        return
      }
      const rect = anchor.getBoundingClientRect()
      const below = rect.bottom + 8
      panel.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - panel.offsetWidth - 12)) + 'px'
      panel.style.top = Math.max(8, below + panel.offsetHeight < window.innerHeight - 8 ? below : rect.top - panel.offsetHeight - 8) + 'px'
    }
    panel.showModal()
    panel.scrollTop = 0
    position()
    window.addEventListener('resize',position)
    return ()=>{window.removeEventListener('resize',position);panel.close();anchor.focus({preventScroll:true})}
  },[view])
  return <>
    <button ref={trigger} type="button" className="topicInfo" aria-label={'About '+title} aria-haspopup="dialog" onClick={e=>{e.stopPropagation();set('brief')}}><Info size={17} aria-hidden/></button>
    {view && createPortal(<dialog lang="en" dir="ltr" ref={ref} className={'guidePanel '+view} aria-label={title}
      onCancel={e=>{e.preventDefault();e.stopPropagation();set(undefined)}} onClick={e=>{
        e.stopPropagation()
        const r=e.currentTarget.getBoundingClientRect()
        if (e.target===e.currentTarget && (e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)) set(undefined)
      }}>
      <div className="between"><strong>{view==='brief'?title:'User guide'}</strong>
        <button type="button" className="icon" aria-label="Close help" onClick={()=>set(undefined)}><X/></button></div>
      {view==='brief'? <><p>{brief}</p><button type="button" onClick={()=>set('article')}>How it works →</button></> :
        <><Article id={topic} panel/><button type="button" onClick={()=>set(undefined)}>Back to the app</button></>}
    </dialog>,document.querySelector('.app')!)}
  </>
}
