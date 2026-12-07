import { redirect } from 'next/navigation'
import { auth } from '@/lib/auth'
import { db } from '@/lib/db'
import { SettingsNav } from '@/components/app/SettingsNav'

export const dynamic = 'force-dynamic'

type Row = { day: string; feature: string; model: string; calls: bigint; input: bigint; output: bigint; cacheRead: bigint; cacheWrite: bigint; cost: number }

const usd = (n: number) => `$${n < 10 ? n.toFixed(2) : n.toFixed(0)}`
const k = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n))

// ADMIN: Anthropic usage for the last 30 days (AiUsageLog), by day and by feature. Costs are estimates at list prices.
export default async function AiUsagePage() {
  const session = await auth()
  if (!session?.user) redirect('/login')
  if ((session.user as { role?: string }).role !== 'ADMIN') redirect('/positions')

  const since = new Date(Date.now() - 30 * 86_400_000)
  const rows = await db.$queryRaw<Row[]>`
    SELECT to_char(("createdAt" AT TIME ZONE 'UTC') AT TIME ZONE 'America/Montevideo', 'YYYY-MM-DD') AS day,
           feature, model, COUNT(*) AS calls, SUM("inputTokens") AS input, SUM("outputTokens") AS output,
           SUM("cacheReadTokens") AS "cacheRead", SUM("cacheWriteTokens") AS "cacheWrite", SUM("costUsd")::float AS cost
    FROM "AiUsageLog" WHERE "createdAt" >= ${since}
    GROUP BY 1, 2, 3 ORDER BY 1 DESC`
  const r = rows.map((x) => ({ ...x, calls: Number(x.calls), input: Number(x.input), output: Number(x.output), cacheRead: Number(x.cacheRead), cacheWrite: Number(x.cacheWrite), cost: Number(x.cost) }))

  const sum = <T,>(list: T[], f: (t: T) => number) => list.reduce((a, t) => a + f(t), 0)
  const total = { calls: sum(r, (x) => x.calls), cost: sum(r, (x) => x.cost), input: sum(r, (x) => x.input), cacheRead: sum(r, (x) => x.cacheRead) }
  const byFeature = [...new Set(r.map((x) => x.feature))].map((f) => {
    const l = r.filter((x) => x.feature === f)
    return {
      feature: f, calls: sum(l, (x) => x.calls), cost: sum(l, (x) => x.cost), input: sum(l, (x) => x.input), output: sum(l, (x) => x.output),
      cacheRead: sum(l, (x) => x.cacheRead), sonnetShare: sum(l.filter((x) => x.model.includes('sonnet')), (x) => x.cost),
    }
  }).sort((a, b) => b.cost - a.cost)
  const days = [...new Set(r.map((x) => x.day))].sort().reverse()
  const byDay = days.map((d) => {
    const l = r.filter((x) => x.day === d)
    const top = [...new Set(l.map((x) => x.feature))].map((f) => ({ f, c: sum(l.filter((x) => x.feature === f), (x) => x.cost) })).sort((a, b) => b.c - a.c)
    return { day: d, calls: sum(l, (x) => x.calls), cost: sum(l, (x) => x.cost), top: top.slice(0, 3) }
  })
  const maxDay = Math.max(0.0001, ...byDay.map((d) => d.cost))
  const th = 'px-3 py-2 text-left text-xs font-medium text-gray-500 uppercase tracking-wide'
  const td = 'px-3 py-2 text-sm text-gray-700 tabular-nums'

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-gray-900">Settings</h1>
        <p className="text-sm text-gray-500 mt-0.5">Global platform configuration</p>
      </div>
      <SettingsNav />
      <div className="space-y-1">
        <h2 className="text-base font-semibold text-gray-900">AI usage — last 30 days</h2>
        <p className="text-sm text-gray-500">Every Anthropic call is logged with its feature, model and tokens. Costs are estimates at list prices (cache reads at 10%, cache writes at 125% of input).</p>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[['Estimated cost', usd(total.cost)], ['Calls', total.calls.toLocaleString('en-US')], ['Input tokens', k(total.input)], ['Cached input read', k(total.cacheRead)]].map(([l, v]) => (
          <div key={l} className="rounded-xl border border-gray-200 bg-white px-4 py-3"><p className="text-xs text-gray-500">{l}</p><p className="text-xl font-semibold text-[#2F2C29]">{v}</p></div>
        ))}
      </div>

      <div className="rounded-xl border border-gray-200 bg-white overflow-x-auto">
        <p className="px-4 pt-3 text-sm font-semibold text-gray-900">By feature</p>
        <table className="w-full">
          <thead><tr className="border-b-2 border-[#8CF000]">{['Feature', 'Calls', 'Input', 'Output', 'Cache read', 'Est. cost', 'Sonnet share'].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
          <tbody className="divide-y divide-gray-100">
            {byFeature.length === 0 && <tr><td colSpan={7} className="px-3 py-6 text-center text-sm text-gray-400">No AI calls logged yet</td></tr>}
            {byFeature.map((f) => (
              <tr key={f.feature} className="hover:bg-[#F5F0EB]">
                <td className={`${td} font-medium text-gray-900`}>{f.feature}</td>
                <td className={td}>{f.calls.toLocaleString('en-US')}</td>
                <td className={td}>{k(f.input)}</td>
                <td className={td}>{k(f.output)}</td>
                <td className={td}>{k(f.cacheRead)}</td>
                <td className={`${td} font-semibold`}>{usd(f.cost)}</td>
                <td className={td}>{f.cost > 0 ? `${Math.round((f.sonnetShare / f.cost) * 100)}%` : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="rounded-xl border border-gray-200 bg-white overflow-x-auto">
        <p className="px-4 pt-3 text-sm font-semibold text-gray-900">By day (Montevideo)</p>
        <table className="w-full">
          <thead><tr className="border-b-2 border-[#8CF000]">{['Day', 'Calls', 'Est. cost', '', 'Top features'].map((h, i) => <th key={i} className={th}>{h}</th>)}</tr></thead>
          <tbody className="divide-y divide-gray-100">
            {byDay.map((d) => (
              <tr key={d.day} className="hover:bg-[#F5F0EB]">
                <td className={`${td} whitespace-nowrap`}>{d.day}</td>
                <td className={td}>{d.calls.toLocaleString('en-US')}</td>
                <td className={`${td} font-semibold`}>{usd(d.cost)}</td>
                <td className="px-3 py-2 w-40"><div className="h-2 rounded bg-[#F5F0EB]"><div className="h-2 rounded bg-[#2F2C29]" style={{ width: `${Math.max(2, (d.cost / maxDay) * 100)}%` }} /></div></td>
                <td className={`${td} text-xs text-gray-500`}>{d.top.map((t) => `${t.f} ${usd(t.c)}`).join(' · ')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
