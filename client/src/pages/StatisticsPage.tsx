import React, { useEffect, useMemo, useState } from 'react';
import { BarChart, Bar, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis, AreaChart, Area } from 'recharts';
import { api } from '../services/api';
import type { StatisticsSummary } from '../types';
import { formatDuration } from '../utils/readerTheme';
import { useArchiveStore } from '../stores/archiveStore';

export const StatisticsPage: React.FC = () => {
  const { openReader } = useArchiveStore();
  const [stats, setStats] = useState<StatisticsSummary | null>(null);
  const [granularity, setGranularity] = useState<'daily' | 'weekly' | 'monthly'>('daily');

  useEffect(() => {
    api.getStatistics(90).then(setStats).catch(() => setStats(null));
  }, []);

  // Build 90-day calendar heatmap cells from real SQLite daily buckets
  const heatmapDays = useMemo(() => {
    const map = new Map((stats?.daily ?? []).map((d) => [d.day, d.seconds]));
    const cells: Array<{ day: string; seconds: number; level: number }> = [];
    for (let i = 89; i >= 0; i--) {
      const dt = new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10);
      const secs = map.get(dt) ?? 0;
      const level = secs === 0 ? 0 : secs < 600 ? 1 : secs < 1800 ? 2 : secs < 3600 ? 3 : 4;
      cells.push({ day: dt, seconds: secs, level });
    }
    return cells;
  }, [stats]);

  const chartData = useMemo(() => {
    if (!stats) return [];
    if (granularity === 'weekly') return stats.weekly.map((w) => ({ label: w.week, minutes: w.minutes }));
    if (granularity === 'monthly') return stats.monthly.map((m) => ({ label: m.month, minutes: m.minutes }));
    return stats.daily.map((d) => ({ label: d.day.slice(5), minutes: d.minutes }));
  }, [granularity, stats]);

  const levelColor = (lvl: number) => {
    if (lvl === 0) return 'bg-[#181717] border-[var(--border-subtle)]';
    if (lvl === 1) return 'bg-[#C69A63]/25 border-[#C69A63]/30';
    if (lvl === 2) return 'bg-[#C69A63]/45 border-[#C69A63]/50';
    if (lvl === 3) return 'bg-[#C69A63]/70 border-[#C69A63]/75';
    return 'bg-[#E0BC88] border-[#E0BC88]';
  };

  return (
    <div className="space-y-6 pb-24 max-w-5xl mx-auto">
      <div className="border-b border-[var(--border-subtle)] pb-4">
        <span className="font-mono-archive text-xs text-[var(--gold-primary)]">READING TELEMETRY</span>
        <h2 className="text-xl font-semibold text-[var(--text-primary)] mt-1">阅读统计（SQLite 真实会话）</h2>
      </div>

      {/* Summary KPIs */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {[
          { label: '累计有效阅读', value: formatDuration(stats?.totalSeconds ?? 0) },
          { label: '已读书籍数', value: `${stats?.booksReadCount ?? 0} 册` },
          { label: '已读完书籍', value: `${stats?.finishedBooksCount ?? 0} 册` },
          { label: '有效阅读会话', value: `${stats?.sessionCount ?? 0} 次` },
        ].map((k) => (
          <div key={k.label} className="border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-4">
            <div className="text-xs text-[var(--text-secondary)]">{k.label}</div>
            <div className="text-xl font-semibold font-mono-archive text-[var(--gold-highlight)] mt-1.5">{k.value}</div>
          </div>
        ))}
      </div>

      {/* 90-day Heatmap */}
      <div className="border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-5">
        <div className="flex items-center justify-between mb-4">
          <span className="text-sm font-medium text-[var(--text-primary)]">近 90 日阅读热力图</span>
          <span className="text-[11px] text-[var(--text-secondary)]">已排除后台切出与长期无交互闲置时间</span>
        </div>
        <div className="grid grid-cols-15 sm:grid-cols-18 gap-1.5">
          {heatmapDays.map((c) => (
            <div
              key={c.day}
              title={`${c.day}: ${formatDuration(c.seconds)}`}
              className={`aspect-square border ${levelColor(c.level)}`}
            />
          ))}
        </div>
      </div>

      {/* Trend Chart */}
      <div className="border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-5">
        <div className="flex items-center justify-between mb-4">
          <span className="text-sm font-medium text-[var(--text-primary)]">阅读时长趋势（分钟）</span>
          <div className="flex border border-[var(--border-subtle)] text-xs">
            {[
              { id: 'daily', label: '每日' },
              { id: 'weekly', label: '每周' },
              { id: 'monthly', label: '每月' },
            ].map((g) => (
              <button
                key={g.id}
                type="button"
                onClick={() => setGranularity(g.id as typeof granularity)}
                className={`px-3 py-1 cursor-pointer ${
                  granularity === g.id ? 'bg-[var(--gold-primary)] text-[#0B0B0C] font-medium' : 'text-[var(--text-secondary)]'
                }`}
              >
                {g.label}
              </button>
            ))}
          </div>
        </div>

        {chartData.length === 0 ? (
          <div className="h-56 flex items-center justify-center text-xs text-[var(--text-secondary)]">
            尚无阅读会话记录。打开任意书籍阅读一段时间后，此处将显示真实统计曲线。
          </div>
        ) : (
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={chartData}>
                <CartesianGrid stroke="rgba(198,154,99,0.1)" strokeDasharray="3 3" />
                <XAxis dataKey="label" stroke="#8E8880" tick={{ fontSize: 11 }} />
                <YAxis stroke="#8E8880" tick={{ fontSize: 11 }} />
                <Tooltip
                  contentStyle={{ backgroundColor: '#181717', borderColor: 'rgba(198,154,99,0.4)', fontSize: '12px' }}
                  labelStyle={{ color: '#E0BC88' }}
                />
                <Area type="monotone" dataKey="minutes" name="阅读分钟" stroke="#C69A63" fill="rgba(198,154,99,0.25)" />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>

      {/* Leaderboard */}
      <div className="border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-5 space-y-4">
        <span className="text-sm font-medium text-[var(--text-primary)] block">书籍阅读时长排行榜</span>
        {!stats || stats.leaderboard.length === 0 ? (
          <p className="text-xs text-[var(--text-secondary)] py-6 text-center">暂无上榜书籍记录</p>
        ) : (
          <>
            <div className="h-52 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={stats.leaderboard.slice(0, 8)}>
                  <CartesianGrid stroke="rgba(198,154,99,0.1)" strokeDasharray="3 3" />
                  <XAxis dataKey="title" stroke="#8E8880" tick={{ fontSize: 11 }} />
                  <YAxis stroke="#8E8880" tick={{ fontSize: 11 }} />
                  <Tooltip contentStyle={{ backgroundColor: '#181717', borderColor: 'rgba(198,154,99,0.4)', fontSize: '12px' }} />
                  <Bar dataKey="minutes" name="时长(分钟)" fill="#C69A63" />
                </BarChart>
              </ResponsiveContainer>
            </div>
            <div className="divide-y divide-[var(--border-subtle)]">
              {stats.leaderboard.map((item, idx) => (
                <div key={item.id} className="py-2.5 flex items-center justify-between text-xs">
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="font-mono-archive text-[var(--gold-primary)] w-6">{String(idx + 1).padStart(2, '0')}</span>
                    <button
                      type="button"
                      onClick={() => openReader(item.id)}
                      className="text-[var(--text-primary)] hover:text-[var(--gold-highlight)] truncate cursor-pointer"
                    >
                      {item.title}
                    </button>
                    <span className="text-[var(--text-secondary)]">{item.author}</span>
                  </div>
                  <div className="font-mono-archive text-[var(--gold-highlight)] shrink-0">{formatDuration(item.seconds)}</div>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
};
