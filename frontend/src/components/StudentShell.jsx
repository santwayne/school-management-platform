import React, { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Home, Sparkles, BookOpen, TrendingUp, Trophy, Flame, Zap, NotebookPen, LogOut, Bell, GalleryHorizontal, PlaneTakeoff, FileText, CalendarCheck2, GraduationCap, Library, LayoutGrid, X } from 'lucide-react';
import { useAuth } from '../AuthContext';
import { apiRequest } from '../api';
import WaynurMark from './WaynurMark';

function StudentNotificationBell() {
  const [open, setOpen] = useState(false);
  const [feed, setFeed] = useState(null);

  const load = () => apiRequest('/api/notifications').then(setFeed).catch(() => {});

  useEffect(() => {
    load();
    const interval = setInterval(load, 60000);
    return () => clearInterval(interval);
  }, []);

  const markRead = async (id) => {
    try {
      await apiRequest(`/api/notifications/${id}/read`, { method: 'PATCH' });
      load();
    } catch {
      // non-fatal
    }
  };

  const unread = feed?.unread_count || 0;

  return (
    <div className="relative">
      <button onClick={() => setOpen((o) => !o)} className="relative p-2 rounded-full hover:bg-cream-deep/60 transition">
        <Bell className="w-5 h-5 text-ink-soft" />
        {unread > 0 && (
          <span className="absolute -top-0.5 -right-0.5 w-4 h-4 rounded-full bg-terracotta text-white text-[10px] font-semibold flex items-center justify-center">
            {unread > 9 ? '9+' : unread}
          </span>
        )}
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-10" onClick={() => setOpen(false)} />
          {/* Phones: full-width panel under the header (the bell is not at the
              screen edge, so a right-anchored 288px box ran off the left side). */}
          <div className="fixed left-3 right-3 top-16 sm:absolute sm:left-auto sm:right-0 sm:top-auto sm:mt-2 sm:w-80 bg-white rounded-2xl border border-cream-deep/70 shadow-xl z-30 max-h-[70vh] overflow-y-auto">
            <div className="px-4 py-3 border-b border-cream-deep/60 font-display text-sm text-ink">Notifications</div>
            {feed?.notifications?.length === 0 && (
              <div className="px-4 py-6 text-sm text-ink-soft text-center">Nothing yet.</div>
            )}
            {feed?.notifications?.map((n) => (
              <button
                key={n.id}
                onClick={() => markRead(n.id)}
                className={`w-full text-left px-4 py-3 text-sm border-b border-cream-deep/40 last:border-0 hover:bg-cream-deep/30 flex gap-2 ${
                  n.is_read ? 'text-ink-soft' : 'text-ink font-medium'
                }`}
              >
                <span className={`mt-1.5 w-2 h-2 rounded-full shrink-0 ${n.is_read ? 'bg-transparent' : 'bg-terracotta'}`} />
                <span className="min-w-0 break-words">{n.title || n.body}</span>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

const NAV = [
  { to: '/student', label: 'Home', icon: Home, exact: true },
  { to: '/tutor', label: 'Ask AI Tutor', short: 'AI Tutor', icon: Sparkles },
  { to: '/homework', label: 'Homework', icon: BookOpen },
  { to: '/attendance', label: 'Attendance', icon: CalendarCheck2 },
  { to: '/notes', label: 'Notes', icon: NotebookPen },
  { to: '/activities', label: 'Activities', icon: GalleryHorizontal },
  { to: '/certificates', label: 'Certificates', icon: FileText },
  { to: '/results', label: 'Results', icon: GraduationCap },
  { to: '/library', label: 'Library', icon: Library },
  { to: '/progress', label: 'My Progress', short: 'Progress', icon: TrendingUp },
  { to: '/rewards', label: 'Rewards', icon: Trophy },
  { to: '/student/leave', label: 'Leave', icon: PlaneTakeoff },
];

// Phone bottom bar: 4 tabs + "More". All 12 used to be squeezed into one
// row, so labels ran into each other ("HomeworkAttendance"), "Ask AI Tutor"
// wrapped onto 3 lines and the last items were cut off the screen.
const PRIMARY = ['/student', '/tutor', '/homework', '/attendance'];
const isActive = (item, pathname) => (item.exact ? pathname === item.to : pathname.startsWith(item.to));

function initials(name) {
  if (!name) return '?';
  return name.trim().split(/\s+/).slice(0, 2).map((n) => n[0]).join('').toUpperCase();
}

export default function StudentShell({ children }) {
  const { pathname } = useLocation();
  const { user, logout } = useAuth();
  const [rewards, setRewards] = useState(null);
  const [homework, setHomework] = useState(null);

  useEffect(() => {
    apiRequest('/api/student/rewards').then(setRewards).catch(() => {});
    // Same source of truth as the Homework page, so the sidebar count never
    // disagrees with what the student sees when they open Homework.
    apiRequest('/api/student/homework').then(setHomework).catch(() => {});
  }, [pathname]); // refetch on nav so streak/XP/homework stay current as the student does things

  const [moreOpen, setMoreOpen] = useState(false);
  useEffect(() => setMoreOpen(false), [pathname]);
  const primaryItems = NAV.filter((i) => PRIMARY.includes(i.to));
  const moreItems = NAV.filter((i) => !PRIMARY.includes(i.to));
  const moreActive = moreItems.some((i) => isActive(i, pathname));

  const homeworkDone = homework ? homework.filter((h) => h.done).length : 0;
  const homeworkTotal = homework ? homework.length : 0;

  return (
    <div className="min-h-screen bg-cream text-ink font-sans flex flex-col lg:flex-row">
      <aside className="hidden lg:flex w-64 shrink-0 flex-col border-r border-cream-deep/60 bg-white/70 backdrop-blur px-4 py-6 gap-2 sticky top-0 h-screen">
        <div className="flex items-center gap-2 px-2 pb-4">
          <WaynurMark className="h-9 w-9" />
          <span className="font-display text-xl">Waynur</span>
          <span className="ml-auto text-[10px] font-semibold tracking-wider text-terracotta-deep bg-terracotta/10 px-2 py-0.5 rounded-full">STUDENT</span>
        </div>
        <nav className="flex flex-col gap-1.5">
          {NAV.map((item) => {
            const active = item.exact ? pathname === item.to : pathname.startsWith(item.to);
            const Icon = item.icon;
            return (
              <Link
                key={item.to}
                to={item.to}
                className={`flex items-center gap-3 px-3 py-2.5 rounded-2xl text-sm font-medium transition ${
                  active ? 'bg-terracotta text-white shadow-sm' : 'text-ink-soft hover:bg-cream-deep/60 hover:text-ink'
                }`}
              >
                <Icon className="w-5 h-5" />
                {item.label}
              </Link>
            );
          })}
        </nav>
        <div className="mt-auto space-y-3">
          <div className="rounded-2xl p-4 bg-gradient-to-br from-joy-gold/40 to-joy-leaf/30 border border-joy-gold/40">
            <div className="text-xs text-ink-soft">Homework done</div>
            <div className="mt-1 text-sm font-semibold">
              {homework ? (homeworkTotal ? `${homeworkDone} of ${homeworkTotal} tasks` : 'Nothing assigned') : '…'}
            </div>
            <div className="mt-2 h-2 rounded-full bg-white/60 overflow-hidden">
              <div
                className="h-full bg-joy-leaf transition-all duration-700"
                style={{ width: `${homeworkTotal ? Math.min(100, (homeworkDone / homeworkTotal) * 100) : 0}%` }}
              />
            </div>
          </div>

          <button
            onClick={logout}
            className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-2xl text-sm font-medium text-ink-soft hover:bg-cream-deep/60 hover:text-terracotta-deep transition"
          >
            <LogOut className="w-4 h-4" />
            Log out
          </button>
        </div>
      </aside>

      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-20 flex items-center gap-3 px-4 sm:px-5 lg:px-8 py-3 bg-cream/85 backdrop-blur border-b border-cream-deep/60">
          <div className="lg:hidden flex items-center gap-2">
            <WaynurMark className="h-8 w-8" />
          </div>
          <div className="ml-auto flex items-center gap-2 sm:gap-3">
            <StudentNotificationBell />
            <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-amber-warm/20 border border-joy-gold/50">
              <Flame className="w-4 h-4 text-terracotta" />
              <span className="text-sm font-semibold text-ink">{rewards?.streak ?? '—'}</span>
              <span className="hidden sm:inline text-xs text-ink-soft">day streak</span>
            </div>
            <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-joy-gold/25 border border-joy-gold/60">
              <Zap className="w-4 h-4 text-terracotta-deep" />
              <span className="text-sm font-semibold">{rewards?.xp != null ? Number(rewards.xp).toLocaleString('en-IN') : '—'}</span>
              <span className="hidden sm:inline text-xs text-ink-soft">XP</span>
            </div>
            <div className="flex items-center gap-2 pl-2 sm:pl-3 border-l border-cream-deep">
              <div className="w-8 h-8 rounded-full bg-joy-gold flex items-center justify-center text-ink font-semibold text-sm">{initials(user?.name)}</div>
              <div className="hidden sm:block leading-tight">
                <div className="text-sm font-semibold">{user?.name?.split(' ')[0]}</div>
                <div className="text-xs text-ink-soft">{user?.class_name || 'Student'}</div>
              </div>
            </div>
          </div>
        </header>

        <main className="flex-1 px-4 sm:px-5 lg:px-8 py-5 sm:py-6 pb-[calc(6rem+env(safe-area-inset-bottom))] lg:pb-8 max-w-[1200px] w-full space-y-6 overflow-x-hidden">
          {children}
        </main>

        {moreOpen && (
          <div className="lg:hidden fixed inset-0 z-30" role="dialog" aria-label="More">
            <div className="absolute inset-0 bg-black/30" onClick={() => setMoreOpen(false)} />
            <div className="absolute inset-x-0 bottom-0 bg-white rounded-t-3xl px-4 pt-3 pb-[calc(5.5rem+env(safe-area-inset-bottom))] shadow-2xl">
              <div className="flex items-center justify-between px-1 pb-2">
                <span className="font-display text-lg">More</span>
                <button onClick={() => setMoreOpen(false)} className="p-2 rounded-full hover:bg-cream-deep/60" aria-label="Close">
                  <X className="w-5 h-5 text-ink-soft" />
                </button>
              </div>
              <div className="grid grid-cols-4 gap-2">
                {moreItems.map((item) => {
                  const active = isActive(item, pathname);
                  const Icon = item.icon;
                  return (
                    <Link
                      key={item.to}
                      to={item.to}
                      className={`flex flex-col items-center gap-1.5 py-3 rounded-2xl text-[11px] font-medium text-center leading-tight ${active ? 'bg-terracotta/10 text-terracotta-deep' : 'text-ink-soft hover:bg-cream'}`}
                    >
                      <Icon className="w-6 h-6" />
                      {item.short || item.label}
                    </Link>
                  );
                })}
                <button onClick={logout} className="flex flex-col items-center gap-1.5 py-3 rounded-2xl text-[11px] font-medium text-ink-soft hover:bg-cream">
                  <LogOut className="w-6 h-6" />
                  Log out
                </button>
              </div>
            </div>
          </div>
        )}

        <nav className="lg:hidden fixed bottom-0 inset-x-0 z-40 bg-white/95 backdrop-blur border-t border-cream-deep/70 px-1 pt-1.5 pb-[calc(0.375rem+env(safe-area-inset-bottom))] grid grid-cols-5">
          {primaryItems.map((item) => {
            const active = isActive(item, pathname);
            const Icon = item.icon;
            return (
              <Link
                key={item.to}
                to={item.to}
                className={`flex flex-col items-center gap-1 py-1.5 rounded-xl text-[11px] font-medium leading-none whitespace-nowrap ${active ? 'text-terracotta' : 'text-ink-soft'}`}
              >
                <span className={`flex items-center justify-center w-12 h-7 rounded-full transition ${active ? 'bg-terracotta/10' : ''}`}>
                  <Icon className="w-5 h-5" />
                </span>
                {item.short || item.label}
              </Link>
            );
          })}
          <button
            onClick={() => setMoreOpen((o) => !o)}
            className={`flex flex-col items-center gap-1 py-1.5 rounded-xl text-[11px] font-medium leading-none ${moreOpen || moreActive ? 'text-terracotta' : 'text-ink-soft'}`}
          >
            <span className={`flex items-center justify-center w-12 h-7 rounded-full transition ${moreOpen || moreActive ? 'bg-terracotta/10' : ''}`}>
              <LayoutGrid className="w-5 h-5" />
            </span>
            More
          </button>
        </nav>
      </div>
    </div>
  );
}
