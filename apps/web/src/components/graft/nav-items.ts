import type { LucideIcon } from 'lucide-react'
import {
  KeyRound,
  Landmark,
  LayoutDashboard,
  ScrollText,
  Server,
  Settings,
  ShieldCheck,
  Waypoints,
} from 'lucide-react'

/** Primary navigation of the sidebar. */
export const navItems = [
  { href: '/', key: 'overview', icon: LayoutDashboard },
  { href: '/certificates', key: 'certificates', icon: ShieldCheck },
  { href: '/hosts', key: 'hosts', icon: Server },
  { href: '/providers', key: 'providers', icon: Waypoints },
  { href: '/audit', key: 'audit', icon: ScrollText },
  { href: '/settings', key: 'settings', icon: Settings },
] as const

/** Icons for the second-level routes shown in section tabs and the command palette. */
export const sectionIcons = {
  hosts: Server,
  tokens: KeyRound,
  issuers: Landmark,
  dns: Waypoints,
} as const satisfies Record<string, LucideIcon>
