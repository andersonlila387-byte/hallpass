import type { IconName } from './Icon.astro';

export interface Item { label: string; icon: IconName; href?: string }

export const groups: { title: string; items: Item[] }[] = [
  { title: 'Main menu', items: [
    { label: 'Dashboard', icon: 'grid', href: '/dashboard' },
    { label: 'Exams', icon: 'file', href: '/exams' },
    { label: 'Students', icon: 'users', href: '/students' },
    { label: 'Live monitor', icon: 'monitor', href: '/monitor' },
    { label: 'Question bank', icon: 'book', href: '/question-bank' },
  ] },
  { title: 'Management', items: [
    { label: 'Results & analytics', icon: 'chart', href: '/results' },
    { label: 'Grade sheets', icon: 'sheet', href: '/grade-sheets' },
  ] },
  { title: 'Settings & others', items: [
    { label: 'Settings', icon: 'gear', href: '/settings' },
    { label: 'Help & support', icon: 'help', href: '/support' },
    { label: 'Log out', icon: 'out', href: '/login?out=1' },
  ] },
];

export const adminGroups: { title: string; items: Item[] }[] = [
  { title: 'Platform', items: [
    { label: 'Overview', icon: 'grid', href: '/admin' },
    { label: 'Lecturers', icon: 'users', href: '/admin/lecturers' },
    { label: 'Exams', icon: 'file', href: '/admin/exams' },
  ] },
  { title: 'Care', items: [
    { label: 'Reports', icon: 'flag', href: '/admin/reports' },
    { label: 'Email', icon: 'chat', href: '/admin/mail' },
    { label: 'System', icon: 'gear', href: '/admin/system' },
    { label: 'Log out', icon: 'out', href: '/admin/login?out=1' },
  ] },
];

export const isCurrent = (href: string | undefined, path: string) =>
  !!href && (path.replace(/\/$/, '') === href || (href !== '/admin' && path.startsWith(`${href}/`)));
