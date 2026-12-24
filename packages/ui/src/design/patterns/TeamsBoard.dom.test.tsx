import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { TeamsBoardCard } from './TeamsBoard'

it('keeps the Teams card element order, slots and description wiring', () => {
 const host=document.createElement('div')
 host.innerHTML=renderToStaticMarkup(<TeamsBoardCard id="one" title="Checkout" brief="Checkout work" summary="Choose a target" attention unread
  path={[{id:'review',label:'Review',state:'current'}]} faces={<span data-faces="seats">JD</span>} project="storefront" age="2h" open={()=>{}}/>)
 const button=host.querySelector('button')!
 expect(Object.fromEntries(Array.from(button.attributes).filter(attribute=>attribute.name!=='class' && attribute.name!=='aria-describedby').map(attribute=>[attribute.name,attribute.value]))).toEqual({
  type:'button','data-slot':'button','data-variant':'ghost',tabindex:'0','data-team-row':'one','aria-label':'Open Checkout','data-radius':'default','data-spacing':'compact','data-content-inset':'card',
  style:'--card-content-inset:var(--hd-inset-card)',
 })
 expect(Array.from(button.children).map(child=>child.tagName)).toEqual(['SPAN','SPAN','SPAN'])
 expect(button.children[0]?.getAttribute('data-slot')).toBe('team-title')
 expect(button.children[0]?.getAttribute('title')).toBe('Checkout work')
 expect(button.children[1]?.getAttribute('data-slot')).toBe('team-detail')
 expect(button.children[1]?.getAttribute('title')).toBe('Choose a target')
 expect(button.children[1]?.querySelector('[data-slot="state-mark"]')?.getAttribute('data-state')).toBe('needs')
 // Who is on it and how far it got stand on one line with where and when.
 const footer=button.children[2]!, path=footer.querySelector('[data-slot="team-path"]')!
 expect(footer.querySelector('[data-faces]')?.textContent).toBe('JD')
 expect(path.querySelector('[data-slot="segment-meter"]')).not.toBeNull()
 expect(footer.querySelector('.sr-only')?.textContent).toBe('Review · working')
 expect(button.querySelector('[data-slot="team-age"]')?.textContent).toBe('2h')
 expect(button.getAttribute('aria-describedby')?.split(' ').map(id=>host.querySelector(`[id="${id}"]`)?.textContent)).toEqual(['Review · working','Choose a target','storefront·2h'])
})

it('keeps a flag, a path or a code name whole in a Team’s title, and leaves words and long tokens free to wrap', () => {
 const host=document.createElement('div')
 host.innerHTML=renderToStaticMarkup(<TeamsBoardCard id="one" title="Add a --since flag to src/tally.ts for well-known max_rounds" brief="" summary="" path={[]} project="p" age="1h" open={()=>{}}/>)
 const whole=[...host.querySelectorAll('[data-slot="code-token"]')].map(one=>one.textContent)
 expect(whole).toEqual(['--since','src/tally.ts','max_rounds'])
 expect(host.querySelector('[data-slot="team-title"]')?.textContent).toBe('Add a --since flag to src/tally.ts for well-known max_rounds')
 const long=document.createElement('div')
 long.innerHTML=renderToStaticMarkup(<TeamsBoardCard id="two" title={`Read --${'x'.repeat(40)}`} brief="" summary="" path={[]} project="p" age="1h" open={()=>{}}/>)
 expect(long.querySelector('[data-slot="code-token"]')).toBeNull()
})
