import type { TimetableSlot } from './contract'

export const weekdays = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday']
export const dayMinutes = 24 * 60
export const wallMinute = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3))
export const wallTime = (value: number) => {
  const minute = (value + dayMinutes) % dayMinutes
  return String(Math.floor(minute / 60)).padStart(2,'0') + ':' + String(minute % 60).padStart(2,'0')
}
export const isOvernight = (slot: TimetableSlot) => slot.endTime < slot.startTime
export const spanText = (slot: TimetableSlot) => slot.startTime + '–' + slot.endTime + (isOvernight(slot) ? ' +1' : '')
export type Block = { slot:TimetableSlot, start:number, end:number, continuation:boolean }

// Both pieces of an overnight class edit the same recurring record.
// Half-open intervals make back-to-back classes work, including Saturday into Sunday.
export function blocksOn(slots:TimetableSlot[], weekday:number):Block[] {
  const rows:Block[] = []
  for (const slot of slots) {
    const start = wallMinute(slot.startTime)
    const end = wallMinute(slot.endTime)
    if (slot.weekday === weekday)
      rows.push({slot, start, end:end<start ? dayMinutes : end, continuation:false})
    if (end<start && end>0 && (slot.weekday+1)%7===weekday)
      rows.push({slot, start:0, end, continuation:true})
  }
  return rows.sort((a,b)=>a.start-b.start)
}
export function conflict(slots: TimetableSlot[], draft: TimetableSlot) {
  for (const weekday of [draft.weekday,(draft.weekday+1)%7]) {
    const [part]=blocksOn([draft],weekday)
    if(!part) continue
    const clash=blocksOn(slots,weekday).find(b=>b.slot.id!==draft.id && part.start<b.end && b.start<part.end)
    if (clash) return clash.slot
  }
}

// Prefer a free hour in the school day when the user did not choose a time.
export function suggestStart(slots:TimetableSlot[],weekday:number) {
  const taken=blocksOn(slots,weekday)
  for(const [lo,hi] of [[540,1380],[0,540]]) {
    for(let t=lo;t<=hi;t+=15) if (!taken.some(b=>b.start<t+60 && b.end>t)) return t
  }
  return 540
}
