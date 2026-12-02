/** Compute an expected occurrence from its original date, so a January 31
 * schedule returns to the 31st after February instead of drifting to the 28th. */
export function nextGivingDate(start:string, interval:number, unit:'week'|'month'|'year', today:string):string|null {
  const parse=(value:string)=>{
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
    const date=new Date(`${value}T00:00:00Z`)
    return Number.isNaN(date.getTime()) || date.toISOString().slice(0,10)!==value ? null : date
  }
  const first=parse(start), now=parse(today)
  if (!first || !now || !Number.isInteger(interval) || interval<1 || interval>120 || !['week','month','year'].includes(unit)) return null
  if (first>=now) return start
  if (unit==='week') {
    const step=interval*7*86_400_000
    const result=new Date(first.getTime()+Math.ceil((now.getTime()-first.getTime())/step)*step)
    return result.getUTCFullYear()>9999 ? null : result.toISOString().slice(0,10)
  }
  const step=unit==='year'?interval*12:interval
  const firstMonth=first.getUTCFullYear()*12+first.getUTCMonth(), currentMonth=now.getUTCFullYear()*12+now.getUTCMonth()
  let count=Math.max(0,Math.floor((currentMonth-firstMonth)/step))
  const occurrence=(n:number)=>{
    const month=firstMonth+n*step, year=Math.floor(month/12), monthIndex=month%12
    if (year>9999) return null
    const last=new Date(0); last.setUTCHours(0,0,0,0); last.setUTCFullYear(year,monthIndex+1,0)
    const result=new Date(0); result.setUTCHours(0,0,0,0); result.setUTCFullYear(year,monthIndex,Math.min(first.getUTCDate(),last.getUTCDate()))
    return result
  }
  let result=occurrence(count)
  if (result && result<now) result=occurrence(++count)
  return result ? result.toISOString().slice(0,10) : null
}
