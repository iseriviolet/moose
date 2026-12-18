import type {ChatVisual} from './contract'

// Native output is validated before IPC. Check the stored envelope and data shapes
// again on restore. Expressions are data: use a math parser, never eval or Function.
type Row = Record<string, unknown>
const row = (v:unknown):v is Row => !!v && typeof v==='object' && !Array.isArray(v)
const label = (v:unknown):v is string => typeof v==='string' && !!v.trim() && [...v].length<=120 && !/[<>\p{Cc}\u202e]/u.test(v)
const number = (v:unknown):v is number => typeof v==='number' && Number.isFinite(v) && Math.abs(v)<=1e12
const range = (v:unknown) => Array.isArray(v) && v.length===2 && v.every(number) && v[0]<v[1]
const list = (v:unknown, max:number, valid:(r:Row)=>boolean, min=1) =>
  Array.isArray(v) && v.length>=min && v.length<=max && v.every(x=>row(x)&&valid(x))
const optionalLabel = (v:unknown) => v===undefined || label(v)
const color = (v:unknown) => v===undefined || v==='moss' || v==='peach' || v==='wheat' || v==='heather'

function rawDiagram(s:string) {
  const [head,...lines]=s.trim().split(/\r?\n/).map(l=>l.trim())
  const node=/^([a-zA-Z][a-zA-Z0-9_]{0,31})(?:\[[\p{L}\p{N} _.,()-]{1,120}\])?$/u
  const reserved=/^(?:end|click|classDef|style|constructor|prototype)$/
  return /^(graph|flowchart) (TD|LR)$/.test(head) && lines.length>0 && lines.length<=64 &&
    lines.every(l=>{const parts=l.split('-->'); return parts.length===2 && parts.every(x=>{
      const m=node.exec(x.trim()); return !!m && !reserved.test(m[1])
    })})
}
function plot(s:Row, surface:boolean) {
  if(!range(s.xRange)||!range(s.yRange)||!optionalLabel(s.zLabel)) return false
  const names=new Set(['x','pi','e',...(surface?['y']:[])])
  if(s.sliders!==undefined && !list(s.sliders,8,p=>{
    if(typeof p.name!=='string'|| !/^[a-z]$/.test(p.name) || names.has(p.name))return false
    names.add(p.name)
    return optionalLabel(p.label) && number(p.min)&&number(p.max)&&number(p.step)&&number(p.value) &&
      p.min<p.max && p.value>=p.min && p.value<=p.max && p.step>0 && p.step<=p.max-p.min && (p.max-p.min)/p.step<=100000
  },0)) return false
  const expr=(v:unknown)=>typeof v==='string' && !!v.trim() && v.length<=512 &&
    /^[\sa-z0-9.,()+*/^-]+$/.test(v) &&
    (v.match(/log10|[a-z]+/g)??[]).every(t=>names.has(t)||/^(sin|cos|tan|asin|acos|atan|exp|ln|log|log10|abs|sqrt|min|max|pow|ceil|floor)$/.test(t))
  if(surface)return expr(s.expr)
  return list(s.curves,12,c=>expr(c.expr)&&optionalLabel(c.label)&&color(c.color)&&(c.dashed===undefined||typeof c.dashed==='boolean')) &&
    (s.points===undefined||list(s.points,128,p=>number(p.x)&&number(p.y)&&optionalLabel(p.label)&&(p.style===undefined||p.style==='open'||p.style==='filled'),0)) &&
    (s.asymptotes===undefined||list(s.asymptotes,16,a=>(a.axis==='x'||a.axis==='y')&&number(a.value)&&optionalLabel(a.label),0))
}
export function validVisual(v:unknown, legacy=false):v is ChatVisual{
  if(!row(v)||!label(v.id)||!label(v.title)||typeof v.spec!=='string'||new TextEncoder().encode(v.spec).length>16384)return false
  if(v.kind==='mermaid' && rawDiagram(v.spec))return true
  try {
    const s:unknown=JSON.parse(v.spec,(key,value)=>{
      if(['__proto__','constructor','prototype'].includes(key)||typeof value==='number'&&!Number.isFinite(value))throw 'invalid'
      return value
    })
    if(!row(s) || !optionalLabel(s.xLabel)||!optionalLabel(s.yLabel)) return false
    // Original practice chats used these two preset formats.
    if(legacy && v.kind==='plot2d' && s.curve==='square')return [s.a,s.min,s.max,s.step].every(number)
    if(legacy && v.kind==='chart' && s.type==='steps')return Array.isArray(s.items)&&s.items.every(item=>typeof item==='string')
    if(v.kind==='plot2d'||v.kind==='plot3d')return plot(s,v.kind==='plot3d')
    if(v.kind==='chart')return (s.chartType==='bar'||s.chartType==='line'||s.chartType==='scatter') &&
      list(s.series,12,r=>label(r.label)&&color(r.color)&&list(r.points,512,p=>(number(p.x)||label(p.x))&&number(p.y)))
    if(v.kind==='mermaid'){
      const ids=new Set<string>()
      return (s.direction==='TD'||s.direction==='LR') &&
        list(s.nodes,64,n=>{
          if(!label(n.id)||!/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(n.id)||['constructor','prototype','end'].includes(n.id)||ids.has(n.id)||!label(n.label))return false
          ids.add(n.id)
          return true
        }) && list(s.edges,128,e=>label(e.from)&&label(e.to)&&ids.has(e.from)&&ids.has(e.to)&&optionalLabel(e.label),0)
    }
  }catch {return false}
  return false
}
