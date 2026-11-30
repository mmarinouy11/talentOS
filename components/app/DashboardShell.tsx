import { redirect } from 'next/navigation'
import { auth } from '@/lib/auth'
import { db } from '@/lib/db'
import Image from 'next/image'
import type { Role } from '@prisma/client'
import { SidebarNav } from '@/components/app/SidebarNav'
import { SidebarLogout } from '@/components/app/SidebarLogout'
import { GmailReminderBanner } from '@/components/app/GmailReminderBanner'
import Link from 'next/link'
import { BookOpen } from 'lucide-react'

const navItems = [
  { href: '/', label: 'Home' },
  { href: '/positions', label: 'Positions' },
  { href: '/candidates', label: 'Candidates' },
  { href: '/redeployment', label: 'Redeployment' },
  { href: '/opportunities', label: 'Opportunities' },
  { href: '/vendors', label: 'Partners' },
  { href: '/reports', label: 'Reports' },
  { href: '/profile', label: 'My Profile' },
]

// Sidebar + main area shared by the (dashboard) layout and the signed-in home at /
export async function DashboardShell({
  children,
}: {
  children: React.ReactNode
}) {
  const session = await auth()

  if (!session?.user) {
    redirect('/login')
  }

  const user = session.user as { id?: string; name?: string | null; email?: string | null; role?: Role }

  const dbUser = user.id
    ? await db.user.findUnique({ where: { id: user.id }, select: { gmailConnectedEmail: true } })
    : null
  const gmailConnected = !!dbUser?.gmailConnectedEmail

  const items = [...navItems]
  if (user.role === 'ADMIN') {
    items.push({ href: '/settings', label: 'Settings' })
  }

  return (
    <div className="flex min-h-screen bg-white">
      <aside className="w-44 flex-shrink-0 bg-[#F5F0EB] border-r border-[#DADADA] flex flex-col">
        <div className="px-4 py-4 border-b border-[#DADADA]">
          {/* Replace /public/tenarai-logo-black.png with the real logo asset */}
          {/* Logo and product name stacked so they fit the narrow sidebar without wrapping */}
          <div className="flex flex-col items-start gap-1">
            <Image
              src="/tenarai-logo-black.png"
              alt="Tenarai"
              height={22}
              width={100}
            />
            <span className="text-xs text-[#6E6A65] whitespace-nowrap">TalentOS</span>
          </div>
        </div>

        <SidebarNav items={items} />

        {/* Training: every logged-in user */}
        <div className="px-2 pb-2">
          <Link href="/training" className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium text-[#6E6A65] hover:bg-white/50 hover:text-[#000000] transition-colors">
            <BookOpen size={15} aria-hidden /> Training
          </Link>
        </div>

        <div className="px-4 py-4 border-t border-[#DADADA] min-w-0">
          <p className="text-sm font-medium text-[#000000] truncate">
            {user.name ?? user.email}
          </p>
          <p className="text-xs text-[#6E6A65] mt-0.5 truncate">
            {user.role?.replace(/_/g, ' ')}
          </p>
          <SidebarLogout />
        </div>
      </aside>

      <main className="flex-1 flex flex-col min-w-0">
        {!gmailConnected && <GmailReminderBanner />}
        <div className="px-2 py-4 md:px-4 md:py-8 flex-1">{children}</div>
      </main>
    </div>
  )
}
