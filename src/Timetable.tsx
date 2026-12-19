import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react'
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight, Clock3, ImagePlus, Plus, X } from 'lucide-react'
import type { TimetableSlot } from './contract'
import { dateText, day, minutes, subject } from './model'
import { AddSubject, Circle, Empty, go, IconButton, useStore } from './shared'
import { ScheduleImportSheet } from './ScheduleImportSheet'
import { blocksOn, dayMinutes, spanText, suggestStart, wallMinute, wallTime, weekdays, type Block } from './schedule'

type View = 'week' | 'day' | 'agenda'
const weekFrom = (date:Date) => day(date,-date.getDay())
const dates = (date: Date, count: number) => Array.from({length:count}, (_,i)=>day(date,i))
const sameDate = (a: Date, b:Date) => a.toDateString()===b.toDateString()
const monthTitle = (d:Date) => d.toLocaleDateString('en-US',{month:'long',year:'numeric'})
const shortMonth = (d:Date) => d.toLocaleDateString('en-US',{month:'short'})
const hours = Array.from({length:24},(_,i)=>i)
const pos = (minute:number) => 100*minute/dayMinutes+'%'
const bounds = (start:number,end:number) => ({top:pos(start),height:pos(end-start)})
function rangeTitle(days:Date[]) {
  const a=days[0], b=days.at(-1)!
  if (a.getFullYear()!==b.getFullYear()) return shortMonth(a)+' '+a.getFullYear()+' – '+shortMonth(b)+' '+b.getFullYear()
  return a.getMonth()===b.getMonth()? monthTitle(a): shortMonth(a)+' – '+shortMonth(b)+' '+b.getFullYear()
}
function zone(date:Date) {
  const value=-date.getTimezoneOffset(), abs=Math.abs(value)
  return 'GMT'+(value<0?'−':'+')+Math.floor(abs/60)+(abs%60?':'+String(abs%60).padStart(2,'0'):'')
}

// The month picker changes the visible dates without changing the recorder's clock.
function MonthPicker({selected,pick,close}:{selected:Date,pick:(d:Date)=>void,close:()=>void}){
  const {now}=useStore()
  const [cursor,move]=useState(selected)
  const dialog=useRef<HTMLDialogElement>(null)
  const refocus=useRef(false)
  const month=new Date(cursor.getFullYear(),cursor.getMonth(),1,12)
  const cells=dates(weekFrom(month),42)
  useEffect(()=>{
    const el=dialog.current!
    el.showModal()
    el.querySelector<HTMLButtonElement>('[aria-pressed=true]')?.focus()
    return ()=>el.close()
  },[])
  useEffect(()=>{
    if(!refocus.current)return
    refocus.current=false
    dialog.current?.querySelector<HTMLButtonElement>('[aria-pressed=true]')?.focus()
  },[cursor])
  function skip(n:number) {
    const last=new Date(month.getFullYear(),month.getMonth()+n+1,0,12)
    move(new Date(last.getFullYear(),last.getMonth(),Math.min(cursor.getDate(),last.getDate()),12))
  }
  return <dialog className="month-picker" ref={dialog} onCancel={close} aria-label="Go to date"
    onClick={e=>{if(e.target===e.currentTarget)close()}}>
    <div className="month-body">
      <div className="row">
        <h3 aria-live="polite">{monthTitle(month)}</h3>
        <IconButton icon={ChevronLeft} label="Previous month" onClick={()=>skip(-1)}/>
        <IconButton icon={ChevronRight} label="Next month" onClick={()=>skip(1)}/>
        <IconButton icon={X} label="Close" onClick={close}/>
      </div>
      <div className="month-grid" onKeyDown={e=>{
        const step:Record<string,number>={ArrowRight:1,ArrowLeft:-1,ArrowUp:-7,ArrowDown:7}
        if(!step[e.key])return
        e.preventDefault()
        refocus.current=true
        move(day(cursor,step[e.key]))
      }}>
        {weekdays.map(name=><span key={name}>{name.slice(0,2)}</span>)}
        {cells.map(d=><button key={d.toDateString()} className={d.getMonth()===month.getMonth()?'':'adjacent'}
          tabIndex={sameDate(cursor,d)?0:-1} aria-pressed={sameDate(cursor,d)}
          aria-current={sameDate(now,d)?'date':undefined} aria-label={dateText(d,'date')}
          onClick={()=>pick(d)}>{d.getDate()}</button>)}
      </div>
      <button className="text-link" onClick={()=>pick(day(now,0))}>Go to today</button>
    </div>
  </dialog>
}

type Preview={index:number,start:number,end:number}
type Gesture={
  pointer:number, source:number, first:number, distance:number, downX:number, downY:number, slot?:TimetableSlot
}
type AddClass=(date:Date,start?:number,end?:number)=>void

function TimeGrid({days,anchor,focusDay,add,revision}:{
  days:Date[],anchor:Date,focusDay:(date:Date)=>void,add:AddClass,revision:number
}) {
  const {db,now,open}=useStore()
  const pane=useRef<HTMLDivElement>(null)
  const body=useRef<HTMLDivElement>(null)
  const gesture=useRef<Gesture|null>(null)
  const [preview,setPreview]=useState<Preview|null>(null)
  const draft=useRef<Preview|null>(null)
  const nowAt=wallMinute(minutes(now))
  const todayIndex=days.findIndex(d=>sameDate(d,now))
  const focusIndex=days.findIndex(d=>sameDate(d,anchor))
  const firstDate=days[0].toDateString()
  const byDay=days.map(d=>blocksOn(db.slots,d.getDay()))
  const lastFocus=useRef(-1)

  // 24 hours remain available. Open near the first lecture, keeping the active time in view.
  useLayoutEffect(()=>{
    const scroller=pane.current!, sheet=body.current!
    const header=scroller.querySelector<HTMLElement>('.time-header')!
    const column=sheet.querySelectorAll<HTMLElement>('.time-day')[Math.max(0,focusIndex)]
    const place=()=>{
      const gutter=header.children[0].getBoundingClientRect().width
      const x=column.getBoundingClientRect().x-sheet.getBoundingClientRect().x
      scroller.scrollLeft=Math.max(0,x-gutter-(scroller.clientWidth-gutter-column.offsetWidth)/2)
    }
    if(scroller.scrollHeight > scroller.clientHeight + 2) {
      const perMinute=sheet.offsetHeight/dayMinutes
      const available=(scroller.clientHeight-header.offsetHeight)/perMinute
      let top=7*60-15
      const early=Math.min(...byDay.flat().map(p=>p.start))
      if(early<top+15 && early>=300)top=early-30
      if(todayIndex>=0 && (nowAt<top+15 || nowAt>top+available-30 || revision!==lastFocus.current && revision>0)){
        top=nowAt-available*.36
      } else if(days.length===1 && Number.isFinite(early) && (early<top||early>top+available-30))top=early-30
      scroller.scrollTop=Math.max(0,top*perMinute)
    }
    lastFocus.current=revision
    place()
    const observer=new ResizeObserver(place)
    observer.observe(scroller)
    return ()=>observer.disconnect()
  },[firstDate,days.length,focusIndex,revision])

  function clear(){
    gesture.current=null
    draft.current=null
    setPreview(null)
  }
  useEffect(()=>{
    const cancel=(e:KeyboardEvent)=>{if(e.key==='Escape')clear()}
    window.addEventListener('keydown',cancel)
    return ()=>window.removeEventListener('keydown',cancel)
  },[])

  const clamp=(value:number,lo:number,hi:number)=>Math.min(hi,Math.max(lo,value))
  function timeAt(y:number){
    const rect=body.current!.getBoundingClientRect()
    return clamp((y-rect.top)*dayMinutes/rect.height,0,dayMinutes-1)
  }
  function clickTime(index:number,y:number) {
    const raw=timeAt(y),taken=byDay[index]
    const previous=taken.filter(o=>o.end<=raw).at(-1)
    const next=taken.find(o=>o.start>raw)
    const start=Math.max(previous?.end??0,Math.floor(raw/15)*15)
    add(days[index],start,Math.min(start+60,next?.start??dayMinutes))
  }
  function startDrag(e:PointerEvent<HTMLButtonElement>,index:number,block?:Block) {
    // Leave touch gestures to the native scroller. A tap still opens the complete editor.
    if(e.button!==0 || e.pointerType==='touch' || !e.isPrimary || block?.continuation)return
    const first=timeAt(e.clientY)
    gesture.current={pointer:e.pointerId,source:index,first,distance:first-(block?.start??0),downX:e.clientX,downY:e.clientY,slot:block?.slot}
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  function drag(e:PointerEvent<HTMLDivElement>) {
    const g=gesture.current
    if(!g||g.pointer!==e.pointerId)return
    if(!draft.current && Math.hypot(g.downX-e.clientX,g.downY-e.clientY)<6)return
    const t=timeAt(e.clientY)
    let next:Preview
    if(g.slot){
      const lanes=Array.from(body.current!.querySelectorAll<HTMLElement>('.time-day'))
      const lane=lanes.findIndex(el=>e.clientX<el.getBoundingClientRect().right)
      const index=lane<0?days.length-1:lane
      const duration=(wallMinute(g.slot.endTime)-wallMinute(g.slot.startTime)+dayMinutes)%dayMinutes
      const start=clamp(Math.round((t-g.distance)/15)*15,0,dayMinutes-15)
      next={index,start,end:start+duration}
    } else {
      const a=Math.floor(Math.min(t,g.first)/15)*15
      const b=Math.max(a+15,Math.round(Math.max(t,g.first)/15)*15)
      next={index:g.source,start:a,end:Math.min(dayMinutes,b)}
    }
    draft.current=next
    setPreview(next)
  }
  // Resolve on click so one pointer release can never open two editors.
  function edit(index:number,slot?:TimetableSlot,clickY?:number) {
    const dest=draft.current
    clear()
    if(dest){
      const date=days[dest.index]
      if (slot)open({...slot,weekday:date.getDay() as TimetableSlot['weekday'],startTime:wallTime(dest.start),endTime:wallTime(dest.end)})
      else add(date,dest.start,dest.end)
    }else if(slot)open(slot)
    else if(clickY!==undefined) clickTime(index,clickY)
    else add(days[index])
  }

  return <div className="time-window" role="region" aria-label="Class times" ref={pane} tabIndex={0}>
    <div className={'time-canvas'+(days.length===1?' single-day':'')} style={{'--days':days.length} as CSSProperties}>
      <div className="time-header">
        <div className="time-zone" title={Intl.DateTimeFormat().resolvedOptions().timeZone}>{zone(anchor)}</div>
        {days.map((date,index)=><button className="date-head" key={date.toDateString()} onClick={()=>focusDay(date)}
          aria-current={index===todayIndex?'date':undefined}
          title={(days.length===7?'Show day · ':'Back to week · ')+dateText(date,'full')}>
          <span>{dateText(date,days.length===1?'long':'day')}</span>
          <strong>{date.getDate()}</strong>
        </button>)}
      </div>
      <div className="time-body" ref={body} onPointerMove={drag} onPointerCancel={clear}
        onPointerUp={()=>{gesture.current=null;window.setTimeout(clear,0)}}>
        <div className="hour-axis">
          {hours.map(h=><time key={h} style={{top:pos(h*60)}} hidden={todayIndex>=0 && Math.abs(h*60-nowAt)<28}>{wallTime(h*60)}</time>)}
          {todayIndex>=0 && <time className="time-now" style={{top:`clamp(10px, ${pos(nowAt)}, 100% - 10px)`}}>{minutes(now)}</time>}
        </div>
        {days.map((date,index)=>{
          const today=todayIndex===index
          const current=today && byDay[index].some(b=>b.start<=nowAt&&nowAt<b.end)
          return <section className={'time-day'+(today?' is-current':'')} key={date.toDateString()} aria-label={dateText(date,'full')}>
            <button className="time-empty" aria-label={'Add a class on '+dateText(date,'full')} tabIndex={-1}
              onPointerDown={e=>startDrag(e,index)}
              onClick={e=>edit(index,undefined,e.detail===0?undefined:e.clientY)} />
            {byDay[index].map(block=>{
              const {slot,start,end,continuation}=block
              const subjectData=subject(db,slot.subjectId)
              const active=today&&start<=nowAt&&nowAt<end
              const label=[subjectData.name,spanText(slot),slot.room,continuation?'Continues from '+weekdays[slot.weekday]:'',active?'Now':''].filter(Boolean).join(' · ')
              return <button key={slot.id} type="button" aria-label={label} title={label}
                aria-current={active?'time':undefined} style={bounds(start,end)}
                className={`time-class hue-${subjectData.accentToken}${continuation?' continued':''}${end===dayMinutes && slot.endTime!=='00:00'?' to-next':''}`}
                onPointerDown={e=>startDrag(e,index,block)} onClick={()=>edit(index,slot)}>
                  <span className="class-info">
                    <strong>{continuation?'↳ ':''}{subjectData.name}</strong>
                    <span className="class-range">{spanText(slot)}</span>
                    {slot.room && <span className="class-room">{slot.room}</span>}
                  </span>
              </button>
            })}
            {today&&<div className={'time-rule'+(current?' occupied':'')} style={{top:pos(nowAt)}} aria-hidden="true" />}
            {preview?.index===index&&<div className="time-draft" style={bounds(preview.start,Math.min(preview.end,dayMinutes))}>
              <span>{wallTime(preview.start)}–{wallTime(preview.end)}{preview.end>=dayMinutes?' +1':''}</span>
            </div>}
          </section>
        })}
      </div>
    </div>
  </div>
}

function AgendaList({days,add}:{days:Date[],add:AddClass}) {
  const {db,now,open}=useStore()
  return <div className="week-agenda">{days.map(date=>{
    const blocks=blocksOn(db.slots,date.getDay())
    return <section key={date.toDateString()} className="agenda-day">
      <button aria-current={sameDate(date,now)?'date':undefined} onClick={()=>add(date)} title={'Add class on '+dateText(date,'full')}>
        {dateText(date,'day')} {date.getDate()}<Plus/>
      </button>
      <div>{blocks.length?blocks.map(({slot,continuation})=>{
        const s=subject(db,slot.subjectId)
        return <button key={slot.id} className="agenda-class" onClick={()=>open(slot)}>
          <time>{spanText(slot)}</time>
          <span><Circle s={s}/>{continuation?'↳ ':''}{s.name}</span>
          <span className="fine">{slot.room}</span>
        </button>
      }):<button className="agenda-free" onClick={()=>add(date)}>No classes</button>}</div>
    </section>
  })}</div>
}

export function Timetable() {
  const {db,now,open}=useStore()
  const [selected,select]=useState<Date|null>(null)
  const [view,setView]=useState<View>('week')
  const [choosing,showPicker]=useState(false)
  const [showImport,setShowImport]=useState(false)
  const [revision,jump]=useState(0)
  const anchor=selected??day(now,0)
  const days=view==='day'?[anchor]:dates(weekFrom(anchor),7)
  const hasSamples=Object.keys(db.samples).length>0
  if(!db.subjects.length){
    return <>
      <Empty title="Plan your weekly classes">
        <p>Add your subjects first, then place classes on the week so moose knows what you are recording.</p>
        <div className="row wrap empty-actions">
          <AddSubject/>
          <button type="button" className="secondary import-btn" aria-label="Import from photo" title="Import from photo or .ics" onClick={()=>setShowImport(true)}>
            <ImagePlus aria-hidden="true"/><span>Import from photo</span>
          </button>
        </div>
      </Empty>
      {showImport && <ScheduleImportSheet onClose={()=>setShowImport(false)}/>}
    </>
  }
  function add(date:Date,start=suggestStart(db.slots,date.getDay()),end=start+60) {
    if(!db.subjects.length) return open({editSubject:''})
    open({id:'',subjectId:db.subjects[0].id,weekday:date.getDay() as TimetableSlot['weekday'],
      startTime:wallTime(start),endTime:wallTime(end),room:''})
  }
  function step(n:number) {select(day(anchor,n*(view==='day'?1:7)))}
  function today(){select(null);jump(n=>n+1)}
  const scale=view==='day'?'day':'week'
  return <div className="calendar">
    <div className="calendar-bar">
      <div className="period-controls">
        <button type="button" className="secondary today-button" onClick={today}>Today</button>
        <IconButton label={'Previous '+scale} icon={ChevronLeft} onClick={()=>step(-1)}/>
        <IconButton label={'Next '+scale} icon={ChevronRight} onClick={()=>step(1)}/>
      </div>
      <button className="month-title" onClick={()=>showPicker(true)} aria-haspopup="dialog" title="Go to date">
        <span aria-live="polite">{rangeTitle(days)}</span><ChevronDown/>
      </button>
      <div className="calendar-actions">
        <select value={view} aria-label="Calendar view" onChange={e=>setView(e.target.value as View)}>
          <option value="week">Week</option><option value="day">Day</option><option value="agenda">Agenda</option>
        </select>
        <button type="button" className="secondary import-btn" aria-label="Import from photo" title="Import from photo or .ics" onClick={()=>setShowImport(true)}>
          <ImagePlus aria-hidden="true"/><span>Import from photo</span>
        </button>
        <button className="primary add-class" aria-label="Add class" onClick={()=>add(anchor)}><Plus/><span>Add class</span></button>
      </div>
    </div>
    {choosing&&<MonthPicker selected={anchor} close={()=>showPicker(false)} pick={d=>{select(d);showPicker(false);jump(n=>n+1)}}/>}
    {showImport&&<ScheduleImportSheet onClose={()=>setShowImport(false)}/>}
    {!db.slots.length && <div className="notice calendar-empty row between">
      <span>No weekly classes scheduled yet. Click any time slot or Add class to build your week.</span>
      <button type="button" className="text-link" onClick={()=>add(anchor)}><Plus/>Add first class</button>
    </div>}
    {view==='agenda'?<AgendaList days={days} add={add}/>:
      <TimeGrid days={days} anchor={anchor} add={add} revision={revision}
        focusDay={d=>{select(d);setView(view==='day'?'week':'day')}}/>}
    <div className="calendar-note fine">
      <CalendarDays/><span>Classes repeat weekly. {view==='agenda'?'Select a class to edit it.':<>Select an empty time to add one.<span className="week-swipe">{view==='week'?' Swipe across for more days.':''}</span></>}</span>
      {hasSamples ? (
        <button className="row" onClick={()=>open('clock')}><Clock3/>{db.useClock?'Device':'Demo'} · {minutes(now)}</button>
      ) : (
        <span className="row"><Clock3/>Device · {minutes(now)}</span>
      )}
    </div>
    <div className="subject-strip" aria-label="Subject libraries">
      {db.subjects.map(s=><button key={s.id} onClick={()=>go('library/'+s.id)}><Circle s={s}/>{s.name}</button>)}
      <button onClick={()=>open({editSubject:''})}><Plus/>Add subject</button>
    </div>
  </div>
}
