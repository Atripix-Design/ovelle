/** Square returns RFC 3339 timestamps with up to nanosecond precision. Keep
 * full precision for version comparisons; JavaScript Date alone truncates it. */
export function squareTimestampNanos(value:unknown):bigint {
  if (typeof value !== 'string') throw new Error('Invalid Square timestamp')
  const match=/^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(?:\.(\d{1,9}))?(Z|([+-])(\d\d):(\d\d))$/.exec(value)
  if (!match) throw new Error('Invalid Square timestamp')
  const [,year,month,day,hour,minute,second,fraction='',zone,,zoneHour='0',zoneMinute='0']=match
  const y=Number(year),m=Number(month),d=Number(day)
  const leap=y%4===0 && (y%100!==0 || y%400===0)
  const lengths=[31,leap?29:28,31,30,31,30,31,31,30,31,30,31]
  if (m<1 || m>12 || d<1 || d>lengths[m-1] || Number(hour)>23 || Number(minute)>59 || Number(second)>59 || Number(zoneHour)>23 || Number(zoneMinute)>59) throw new Error('Invalid Square timestamp')
  const milliseconds=Date.parse(`${year}-${month}-${day}T${hour}:${minute}:${second}${zone}`)
  if (!Number.isFinite(milliseconds)) throw new Error('Invalid Square timestamp')
  return BigInt(milliseconds)*1_000_000n+BigInt(fraction.padEnd(9,'0'))
}
