import type Database from 'better-sqlite3';
import { nowIso, uuid } from '../utils/fs.js';

export interface ReadingSessionInput {
  id?: string;
  bookId: string;
  startedAt: string;
  endedAt: string;
  activeSeconds: number;
  startPercentage: number;
  endPercentage: number;
}

export class StatisticsService {
  constructor(private readonly getDb: () => Database.Database) {}
  private get db(): Database.Database {
    return this.getDb();
  }

  recordSession(input: ReadingSessionInput): { id: string; activeSeconds: number } {
    const id = input.id || uuid();
    // Clamp unreasonable client-reported durations (> 12h per single session) and ignore < 1s
    const secs = Math.max(0, Math.min(12 * 3600, Math.round(input.activeSeconds || 0)));
    const started = input.startedAt || nowIso();
    const ended = input.endedAt || nowIso();

    this.db
      .prepare(`
        INSERT INTO reading_sessions (id, book_id, started_at, ended_at, active_seconds, start_percentage, end_percentage)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          ended_at = excluded.ended_at,
          active_seconds = excluded.active_seconds,
          end_percentage = excluded.end_percentage
      `)
      .run(id, input.bookId, started, ended, secs, input.startPercentage ?? 0, input.endPercentage ?? 0);

    return { id, activeSeconds: secs };
  }

  getSummary(days = 90) {
    const totalRow = this.db
      .prepare(`
        SELECT
          COALESCE(SUM(active_seconds), 0) AS total_seconds,
          COUNT(DISTINCT book_id) AS books_read,
          COUNT(*) AS session_count
        FROM reading_sessions
        WHERE active_seconds > 0
      `)
      .get() as { total_seconds: number; books_read: number; session_count: number };

    const finishedBooks = (
      this.db
        .prepare(
          'SELECT COUNT(*) AS c FROM reading_progress rp JOIN books b ON b.id = rp.book_id WHERE b.deleted_at IS NULL AND rp.percentage >= 99.5',
        )
        .get() as { c: number }
    ).c;

    // Daily aggregation (YYYY-MM-DD local/ISO prefix)
    const sinceIso = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
    const dailyRows = this.db
      .prepare(`
        SELECT substr(started_at, 1, 10) AS day,
               SUM(active_seconds) AS seconds,
               COUNT(DISTINCT book_id) AS books
        FROM reading_sessions
        WHERE substr(started_at, 1, 10) >= ? AND active_seconds > 0
        GROUP BY substr(started_at, 1, 10)
        ORDER BY day ASC
      `)
      .all(sinceIso) as Array<{ day: string; seconds: number; books: number }>;

    const weeklyRows = this.db
      .prepare(`
        SELECT strftime('%Y-W%W', started_at) AS week,
               SUM(active_seconds) AS seconds,
               COUNT(*) AS sessions
        FROM reading_sessions
        WHERE active_seconds > 0
        GROUP BY strftime('%Y-W%W', started_at)
        ORDER BY week DESC
        LIMIT 12
      `)
      .all() as Array<{ week: string; seconds: number; sessions: number }>;

    const monthlyRows = this.db
      .prepare(`
        SELECT substr(started_at, 1, 7) AS month,
               SUM(active_seconds) AS seconds,
               COUNT(DISTINCT book_id) AS books
        FROM reading_sessions
        WHERE active_seconds > 0
        GROUP BY substr(started_at, 1, 7)
        ORDER BY month DESC
        LIMIT 12
      `)
      .all() as Array<{ month: string; seconds: number; books: number }>;

    const leaderboard = this.db
      .prepare(`
        SELECT b.id, b.archive_no, b.title, b.author, b.format,
               SUM(rs.active_seconds) AS seconds,
               COALESCE(rp.percentage, 0) AS progress,
               MAX(rs.ended_at) AS last_session_at
        FROM reading_sessions rs
        JOIN books b ON b.id = rs.book_id
        LEFT JOIN reading_progress rp ON rp.book_id = b.id
        WHERE b.deleted_at IS NULL AND rs.active_seconds > 0
        GROUP BY b.id
        ORDER BY seconds DESC
        LIMIT 15
      `)
      .all() as Array<{
        id: string;
        archive_no: string;
        title: string;
        author: string;
        format: string;
        seconds: number;
        progress: number;
        last_session_at: string;
      }>;

    return {
      totalSeconds: totalRow.total_seconds,
      booksReadCount: totalRow.books_read,
      finishedBooksCount: finishedBooks,
      sessionCount: totalRow.session_count,
      daily: dailyRows.map((d) => ({
        day: d.day,
        seconds: d.seconds,
        minutes: Math.round((d.seconds / 60) * 10) / 10,
        books: d.books,
      })),
      weekly: weeklyRows.reverse().map((w) => ({
        week: w.week,
        seconds: w.seconds,
        minutes: Math.round((w.seconds / 60) * 10) / 10,
        sessions: w.sessions,
      })),
      monthly: monthlyRows.reverse().map((m) => ({
        month: m.month,
        seconds: m.seconds,
        minutes: Math.round((m.seconds / 60) * 10) / 10,
        books: m.books,
      })),
      leaderboard: leaderboard.map((b) => ({
        ...b,
        minutes: Math.round((b.seconds / 60) * 10) / 10,
      })),
    };
  }
}
