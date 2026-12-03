'use client'

import { useEffect, useMemo, useState } from 'react'
import { TRAINING_GROUP_LABELS, type TrainingGroup, type TrainingSection } from '@/lib/training-content'

const GROUPS: TrainingGroup[] = ['start', 'pages', 'process', 'automatic']

export function TrainingView({ sections }: { sections: TrainingSection[] }) {
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<string>(sections[0]?.id ?? '')
  const byId = useMemo(() => new Map(sections.map((s) => [s.id, s])), [sections])

  // URL hash ↔ selected section (/training#fit-score), so sections can be linked from anywhere
  useEffect(() => {
    const fromHash = () => {
      const id = decodeURIComponent(window.location.hash.replace(/^#/, ''))
      if (id && byId.has(id)) setSelected(id)
    }
    fromHash()
    window.addEventListener('hashchange', fromHash)
    return () => window.removeEventListener('hashchange', fromHash)
  }, [byId])

  const open = (id: string) => {
    setSelected(id)
    if (window.location.hash !== `#${id}`) window.history.pushState(null, '', `#${id}`)
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  const q = query.trim().toLowerCase()
  const matches = (s: TrainingSection) => !q || [s.title, s.intro, ...s.steps.flatMap((st) => [st.title, st.text])].join(' ').toLowerCase().includes(q)
  const visible = sections.filter(matches)
  const current = byId.get(selected) ?? sections[0]

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-gray-900">Training</h1>
        <p className="text-sm text-gray-500 mt-0.5">How to use TalentOS, page by page.</p>
      </div>

      <div className="grid gap-6 md:grid-cols-[240px_1fr]">
        {/* Index */}
        <aside className="space-y-4">
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search training…"
            className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm focus:border-[#2F2C29] focus:outline-none"
            aria-label="Search training"
          />
          {visible.length === 0 && <p className="text-sm text-gray-400">No sections match.</p>}
          {GROUPS.map((g) => {
            const items = visible.filter((s) => s.group === g)
            if (items.length === 0) return null
            return (
              <div key={g}>
                {g !== 'start' && <p className="px-2 pb-1 text-xs font-semibold uppercase tracking-wide text-gray-500">{TRAINING_GROUP_LABELS[g]}</p>}
                <ul className="space-y-0.5">
                  {items.map((s) => (
                    <li key={s.id}>
                      <button
                        type="button"
                        onClick={() => open(s.id)}
                        className={`w-full rounded-md px-2 py-1.5 text-left text-sm transition-colors ${current?.id === s.id ? 'bg-[#F5F0EB] font-medium text-[#2F2C29] border-l-[3px] border-l-[#8CF000]' : 'text-gray-700 hover:bg-[#F5F0EB]'}`}
                      >
                        {g === 'start' ? TRAINING_GROUP_LABELS.start : s.title}
                        {s.adminOnly && <span className="ml-1 text-xs font-normal text-gray-500">(admins only)</span>}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )
          })}
        </aside>

        {/* Selected section */}
        {current && (
          <article className="rounded-xl border border-gray-200 bg-white p-5 md:p-6 min-w-0">
            <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">{TRAINING_GROUP_LABELS[current.group]}</p>
            <h2 className="mt-1 text-xl font-semibold text-[#2F2C29]">
              {current.title}
              {current.adminOnly && <span className="ml-2 text-sm font-normal text-gray-500">(admins only)</span>}
            </h2>
            <p className="mt-2 text-sm text-gray-600">{current.intro}</p>
            <ol className="mt-5 space-y-4">
              {current.steps.map((st, i) => (
                <li key={`${current.id}-${i}`} className="flex gap-3">
                  <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#2F2C29] text-xs font-semibold text-[#8CF000]">{i + 1}</span>
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-gray-900">
                      {st.title}
                      {st.adminOnly && <span className="ml-1 font-normal text-gray-500">(admins only)</span>}
                    </p>
                    <p className="mt-0.5 text-sm leading-relaxed text-gray-700">{st.text}</p>
                    {st.link && byId.has(st.link) && (
                      <a href={`#${st.link}`} onClick={(e) => { e.preventDefault(); open(st.link!) }}
                        className="mt-1 inline-block text-sm font-medium text-[#2F2C29] underline decoration-[#8CF000] decoration-2 underline-offset-4 hover:bg-[#F5F0EB]">
                        More on {byId.get(st.link)!.title} →
                      </a>
                    )}
                  </div>
                </li>
              ))}
            </ol>
            {current.related.filter((r) => byId.has(r)).length > 0 && (
              <div className="mt-6 border-t border-gray-100 pt-4 flex flex-wrap gap-x-5 gap-y-2">
                {current.related.filter((r) => byId.has(r)).map((r) => (
                  <a key={r} href={`#${r}`} onClick={(e) => { e.preventDefault(); open(r) }}
                    className="text-sm font-medium text-[#2F2C29] underline decoration-[#8CF000] decoration-2 underline-offset-4 hover:bg-[#F5F0EB]">
                    More on {byId.get(r)!.title} →
                  </a>
                ))}
              </div>
            )}
          </article>
        )}
      </div>
    </div>
  )
}
