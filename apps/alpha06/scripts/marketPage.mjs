import {now, offers, requests} from './orderFixture.mjs'
import deployments from '@vaipakam/contracts/deployments.json' with { type: 'json' }

export const origin = 'https://alpha06.test'
export async function marketPage(browser, language, width, theme, height=844,{desktop=false}={}) {
  const page = await browser.newPage({
    locale:language,viewport:{width,height},hasTouch:!desktop && width<=390,isMobile:!desktop && width<=390,
    serviceWorkers:'block', reducedMotion:'reduce',
  })
  page.setDefaultTimeout(10000)
  await page.clock.setFixedTime(new Date(now))
  await page.addInitScript(theme => { localStorage.theme=theme },theme)
  await page.routeWebSocket('**/*', w=>w.close())
  await page.route('**/*', route=>{
    const u=new URL(route.request().url())
    if(u.pathname==='/health/ingest')return route.fulfill({
      headers:{'access-control-allow-origin':origin},
      json:{chains:[84532,421614,97].map(chainId=>({
        chainId,replay: {replaying: false}, deployment:{diamond:deployments[chainId].diamond,resetPending:false},
      }))},
    })
    if(u.origin!==origin)return route.abort()
    if(u.pathname==='/api/market')return route.fulfill({
      json:{time:now,offers:u.searchParams.has('network')?[]:[...offers,...requests],loans:[]},
    })
    if(!/^\/(?:assets\/[\w.-]+\.(js|css)|[\w-]+\.svg)?$/.test(u.pathname))return route.abort()
    return route.fulfill({path:'dist'+(u.pathname==='/'?'/index.html':u.pathname)})
  })
  return page
}
