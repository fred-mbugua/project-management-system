// ══════════════════════════════════════════════════════════════════════
// Gantt Chart Export Service
// Builds a deterministic, print-accurate model of a project's Gantt chart
// (same scheduling rules as public/js/project-gantt.js) and serializes it
// to visual (PDF / PNG / JPEG / SVG), data (XLSX / CSV / JSON) and project
// (Microsoft Project XML) formats. Every format carries a subtle
// "made with" watermark that links back to the platform.
// ══════════════════════════════════════════════════════════════════════

import * as XLSX from 'xlsx';
import { appConfig } from '../config/app';
import pdfService from './pdf.service';

const DAY_MS = 86400000;
const ROW_H = 44;

export type GanttZoom = 'day' | 'week' | 'month' | 'quarter';
export type GanttPaper = 'auto' | 'a4' | 'a3' | 'letter' | 'fit';
export type GanttExportFormat = 'pdf' | 'png' | 'jpeg' | 'svg' | 'xlsx' | 'csv' | 'json' | 'mspdi';

export const GANTT_EXPORT_FORMATS: GanttExportFormat[] = ['pdf', 'png', 'jpeg', 'svg', 'xlsx', 'csv', 'json', 'mspdi'];

const PX_PER_DAY: Record<GanttZoom, number> = { day: 40, week: 18, month: 7.5, quarter: 3.4 };
const ZOOM_LABEL: Record<GanttZoom, string> = { day: 'Day view', week: 'Week view', month: 'Month view', quarter: 'Quarter view' };

const STATUS_LABELS: Record<string, string> = {
  TODO: 'To do',
  IN_PROGRESS: 'In progress',
  IN_REVIEW: 'In review',
  COMPLETED: 'Completed',
  BLOCKED: 'Blocked',
};

const COLORS = {
  done: '#7E9C88',
  progress: '#C85206',
  review: '#6B5B95',
  todo: '#6B675F',
  late: '#B4372B',
  primary: '#C85206',
  text: '#1C1917',
  muted: '#78716C',
  faint: '#A8A39A',
  border: '#E7E5E4',
  weekend: '#F5F4F2',
  headerBg: '#FAFAF9',
  summaryTrack: '#D4D0C9',
  dep: '#A8A39A',
  conflict: '#DC2626',
};

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAY_INITIALS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

// ── Calendar-day helpers (integer days since epoch; immune to DST) ──────

function dayFromValue(val: unknown, tzOffsetMin: number): number | null {
  if (val === null || val === undefined || val === '') return null;
  const d = val instanceof Date ? val : new Date(String(val));
  const t = d.getTime();
  if (!Number.isFinite(t)) return null;
  return Math.floor((t - tzOffsetMin * 60000) / DAY_MS);
}

function dayToDate(day: number): Date {
  return new Date(day * DAY_MS);
}

function weekday(day: number): number {
  return dayToDate(day).getUTCDay();
}

function isoDay(day: number | null): string {
  if (day === null) return '';
  return dayToDate(day).toISOString().slice(0, 10);
}

function fmtShort(day: number | null): string {
  if (day === null) return '—';
  const d = dayToDate(day);
  return `${d.getUTCDate()} ${SHORT_MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

function fmtCompact(day: number): string {
  const d = dayToDate(day);
  return `${d.getUTCDate()} ${SHORT_MONTHS[d.getUTCMonth()]}`;
}

function monthStart(year: number, month: number): number {
  return Math.floor(Date.UTC(year, month, 1) / DAY_MS);
}

function ymd(day: number): { y: number; m: number; d: number } {
  const d = dayToDate(day);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth(), d: d.getUTCDate() };
}

function escXml(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
    // Strip control characters that are illegal in XML 1.0
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
}

/** Rough sans-serif text width estimate used to truncate SVG labels. */
function approxTextWidth(text: string, fontSize: number, bold = false): number {
  let units = 0;
  for (const ch of text) {
    if ('il.,:;|!\'`'.includes(ch)) units += 0.28;
    else if ('fjtrI() '.includes(ch)) units += 0.36;
    else if ('mwMW@'.includes(ch)) units += 0.86;
    else if (ch >= 'A' && ch <= 'Z') units += 0.66;
    else if (ch >= '0' && ch <= '9') units += 0.56;
    else units += 0.53;
  }
  return units * fontSize * (bold ? 1.06 : 1);
}

function truncateToWidth(text: string, maxWidth: number, fontSize: number, bold = false): string {
  if (approxTextWidth(text, fontSize, bold) <= maxWidth) return text;
  const chars = Array.from(text);
  while (chars.length > 1 && approxTextWidth(chars.join('') + '…', fontSize, bold) > maxWidth) {
    chars.pop();
  }
  return chars.join('').trimEnd() + '…';
}

// ── Model ────────────────────────────────────────────────────────────────

export interface GanttExportOptions {
  zoom?: string;
  status?: string;
  assignee?: string;
  search?: string;
  showDeps?: boolean;
  tzOffsetMin?: number;
  paper?: string;
}

interface GanttTask {
  id: string;
  rowNo: number;
  title: string;
  description: string;
  status: string;
  priority: string;
  assigneeId: string;
  assigneeName: string;
  explicitStart: number | null;
  explicitDue: number | null;
  start: number | null;
  end: number | null;
  isInferred: boolean;
  isUnscheduled: boolean;
  isOverdue: boolean;
  progressPct: number;
  dependsOnTaskId: string | null;
  estimatedHours: number | null;
  actualHours: number | null;
}

interface GanttModel {
  project: {
    id: string;
    name: string;
    code: string;
    clientName: string;
    status: string;
    start: number | null;
    end: number | null;
  };
  allTasks: GanttTask[];
  tasks: GanttTask[]; // filtered + sorted (what the chart shows)
  taskById: Record<string, GanttTask>;
  today: number;
  zoom: GanttZoom;
  pxPerDay: number;
  timelineStart: number;
  timelineEnd: number;
  totalDays: number;
  showDeps: boolean;
  filterNotes: string[];
  summary: {
    span: { start: number; end: number } | null;
    total: number;
    completed: number;
    pct: number;
    overdue: number;
    unscheduled: number;
    conflicts: number;
  };
  generatedAt: Date;
  tzOffsetMin: number;
}

interface Branding {
  appName: string;
  appUrl: string;
  host: string;
  label: string;
}

function getBranding(): Branding {
  const appName = appConfig.appName;
  const appUrl = appConfig.appUrl.replace(/\/+$/, '');
  const host = appUrl.replace(/^https?:\/\//i, '');
  return { appName, appUrl, host, label: `Made with ${appName} · ${host}` };
}

function normalizeTask(raw: any, projStart: number | null, today: number, tz: number): GanttTask {
  const explicitStart = dayFromValue(raw.start_date, tz);
  const explicitDue = dayFromValue(raw.due_date, tz);
  const createdDay = dayFromValue(raw.created_at, tz);
  const estHours = raw.estimated_hours != null ? parseFloat(raw.estimated_hours) : null;
  const estDays = estHours ? Math.max(1, Math.min(30, Math.ceil(estHours / 8))) : 3;

  let start = explicitStart;
  let end = explicitDue;
  let isInferred = false;
  let isUnscheduled = false;

  if (explicitStart !== null && explicitDue !== null) {
    if (explicitDue < explicitStart) end = explicitStart;
  } else if (explicitDue !== null) {
    if (projStart !== null && projStart <= explicitDue && explicitDue - projStart <= 30) start = projStart;
    else if (createdDay !== null && createdDay <= explicitDue && explicitDue - createdDay <= 21) start = createdDay;
    else start = explicitDue - (estDays - 1);
    isInferred = true;
  } else if (explicitStart !== null) {
    end = explicitStart + estDays - 1;
    isInferred = true;
  } else {
    isUnscheduled = true;
  }

  const status = String(raw.status || 'TODO');
  let progress = raw.progress_pct != null ? Number(raw.progress_pct) : 0;
  if (status === 'COMPLETED') progress = 100;
  else if (progress === 0 && status === 'IN_PROGRESS') progress = 35;
  else if (progress === 0 && status === 'IN_REVIEW') progress = 80;

  const assigneeName = raw.first_name ? `${raw.first_name} ${raw.last_name || ''}`.trim() : 'Unassigned';

  return {
    id: String(raw.id),
    rowNo: 0,
    title: String(raw.title || 'Untitled Task'),
    description: String(raw.description || ''),
    status,
    priority: String(raw.priority || 'MEDIUM'),
    assigneeId: raw.assigned_to_id ? String(raw.assigned_to_id) : '',
    assigneeName,
    explicitStart,
    explicitDue,
    start,
    end,
    isInferred,
    isUnscheduled,
    isOverdue: status !== 'COMPLETED' && end !== null && end < today,
    progressPct: Math.max(0, Math.min(100, Math.round(progress || 0))),
    dependsOnTaskId: raw.depends_on_task_id ? String(raw.depends_on_task_id) : null,
    estimatedHours: estHours,
    actualHours: raw.actual_hours != null ? parseFloat(raw.actual_hours) : null,
  };
}

function autoZoom(span: { start: number; end: number } | null): GanttZoom {
  if (!span) return 'week';
  const days = span.end - span.start + 1;
  if (days <= 25) return 'day';
  if (days <= 95) return 'week';
  if (days <= 240) return 'month';
  return 'quarter';
}

export function buildGanttModel(project: any, rawTasks: any[], opts: GanttExportOptions): GanttModel {
  const tz = Number.isFinite(opts.tzOffsetMin) ? Math.max(-900, Math.min(900, Number(opts.tzOffsetMin))) : 0;
  const generatedAt = new Date();
  const today = dayFromValue(generatedAt, tz) as number;
  const projStart = dayFromValue(project.start_date, tz);
  const projEnd = dayFromValue(project.end_date, tz);

  const allTasks = rawTasks.map((t) => normalizeTask(t, projStart, today, tz));
  const taskById: Record<string, GanttTask> = {};
  allTasks.forEach((t) => (taskById[t.id] = t));

  // Filters (mirror the on-screen toolbar)
  const status = String(opts.status || 'ALL').toUpperCase();
  const assignee = String(opts.assignee || 'ALL');
  const q = String(opts.search || '').trim().toLowerCase().slice(0, 200);
  const filterNotes: string[] = [];
  const statusNote: Record<string, string> = {
    ACTIVE: 'Active tasks only',
    COMPLETED: 'Completed tasks only',
    OVERDUE: 'Overdue tasks only',
    BLOCKED: 'Blocked tasks only',
  };
  if (statusNote[status]) filterNotes.push(statusNote[status]);
  if (assignee !== 'ALL') {
    if (assignee === 'UNASSIGNED') filterNotes.push('Unassigned tasks');
    else {
      const who = allTasks.find((t) => t.assigneeId === assignee);
      filterNotes.push(`Assignee: ${who ? who.assigneeName : 'selected member'}`);
    }
  }
  if (q) filterNotes.push(`Search: “${q}”`);

  const tasks = allTasks
    .filter((t) => {
      if (status === 'ACTIVE' && t.status === 'COMPLETED') return false;
      if (status === 'COMPLETED' && t.status !== 'COMPLETED') return false;
      if (status === 'OVERDUE' && !t.isOverdue) return false;
      if (status === 'BLOCKED' && t.status !== 'BLOCKED') return false;
      if (assignee !== 'ALL') {
        if (assignee === 'UNASSIGNED' && t.assigneeId) return false;
        if (assignee !== 'UNASSIGNED' && t.assigneeId !== assignee) return false;
      }
      if (q) {
        const blob = `${t.title} ${t.assigneeName} ${t.description} ${t.priority} ${STATUS_LABELS[t.status] || t.status}`.toLowerCase();
        if (!blob.includes(q)) return false;
      }
      return true;
    })
    .sort((a, b) => {
      if (a.isUnscheduled !== b.isUnscheduled) return a.isUnscheduled ? 1 : -1;
      if (a.start !== null && b.start !== null && a.start !== b.start) return a.start - b.start;
      return a.title.localeCompare(b.title);
    });
  tasks.forEach((t, i) => (t.rowNo = i + 1));

  // Project summary span
  let sStart = projStart;
  let sEnd = projEnd;
  allTasks.forEach((t) => {
    if (t.start !== null && (sStart === null || t.start < sStart)) sStart = t.start;
    if (t.end !== null && (sEnd === null || t.end > sEnd)) sEnd = t.end;
  });
  const span = sStart !== null && sEnd !== null ? { start: sStart, end: Math.max(sStart, sEnd) } : null;

  const zoom: GanttZoom = (['day', 'week', 'month', 'quarter'] as const).includes(opts.zoom as GanttZoom)
    ? (opts.zoom as GanttZoom)
    : autoZoom(span);

  // Timeline bounds (same padding rules as the interactive chart)
  let minD: number | null = projStart;
  let maxD: number | null = projEnd;
  tasks.forEach((t) => {
    if (t.start !== null && (minD === null || t.start < minD)) minD = t.start;
    if (t.end !== null && (maxD === null || t.end > maxD)) maxD = t.end;
  });
  if (minD === null) minD = today - 7;
  if (maxD === null) maxD = today + 21;
  if (today < minD && minD - today <= 60) minD = today;
  if (today > maxD && today - maxD <= 60) maxD = today;
  const padBefore = zoom === 'day' ? 5 : zoom === 'week' ? 10 : 20;
  const padAfter = zoom === 'day' ? 10 : zoom === 'week' ? 18 : 35;
  const minSpan = zoom === 'day' ? 28 : zoom === 'week' ? 56 : zoom === 'month' ? 140 : 270;
  const timelineStart = minD - padBefore;
  let timelineEnd = maxD + padAfter;
  if (timelineEnd - timelineStart < minSpan) timelineEnd = timelineStart + minSpan;

  let conflicts = 0;
  allTasks.forEach((t) => {
    const pred = t.dependsOnTaskId ? taskById[t.dependsOnTaskId] : null;
    if (pred && pred.end !== null && t.start !== null && t.start < pred.end) conflicts++;
  });
  const completed = allTasks.filter((t) => t.status === 'COMPLETED').length;

  return {
    project: {
      id: String(project.id),
      name: String(project.name || 'Project'),
      code: String(project.code || ''),
      clientName: String(project.client_name || ''),
      status: String(project.status || ''),
      start: projStart,
      end: projEnd,
    },
    allTasks,
    tasks,
    taskById,
    today,
    zoom,
    pxPerDay: PX_PER_DAY[zoom],
    timelineStart,
    timelineEnd,
    totalDays: timelineEnd - timelineStart + 1,
    showDeps: opts.showDeps !== false,
    filterNotes,
    summary: {
      span,
      total: allTasks.length,
      completed,
      pct: allTasks.length ? Math.round((completed / allTasks.length) * 100) : 0,
      overdue: allTasks.filter((t) => t.isOverdue).length,
      unscheduled: allTasks.filter((t) => t.isUnscheduled).length,
      conflicts,
    },
    generatedAt,
    tzOffsetMin: tz,
  };
}

// ── SVG renderer ─────────────────────────────────────────────────────────

const PAD = 24;
const TITLE_H = 64;
const LEGEND_H = 26;
const TIER_TOP_H = 24;
const TIER_BOT_H = 22;
const FOOTER_H = 30;
const COL_TASK = 268;
const COL_START = 78;
const COL_END = 78;
const COL_DUR = 46;
const LEFT_W = COL_TASK + COL_START + COL_END + COL_DUR;
const FONT = "'IBM Plex Sans', 'Segoe UI', 'Helvetica Neue', Arial, sans-serif";

function barColor(t: GanttTask): string {
  if (t.isOverdue) return COLORS.late;
  switch (t.status) {
    case 'COMPLETED': return COLORS.done;
    case 'IN_PROGRESS': return COLORS.progress;
    case 'IN_REVIEW': return COLORS.review;
    case 'BLOCKED': return COLORS.late;
    default: return COLORS.todo;
  }
}

function chartWidth(m: GanttModel): number {
  const canvasW = Math.max(640, Math.round(m.totalDays * m.pxPerDay));
  return PAD * 2 + LEFT_W + canvasW;
}

function canvasWidth(m: GanttModel): number {
  return Math.max(640, Math.round(m.totalDays * m.pxPerDay));
}

function chromeHeight(): number {
  return PAD + TITLE_H + LEGEND_H + TIER_TOP_H + TIER_BOT_H + ROW_H /* summary row */ + FOOTER_H + 8;
}

interface SvgPageOptions {
  rowFrom: number;
  rowTo: number; // exclusive
  pageNo?: number;
  pageCount?: number;
  height?: number; // force page height (PDF pages); otherwise tight
  includeWatermark: boolean;
}

function renderSvg(m: GanttModel, o: SvgPageOptions): { svg: string; width: number; height: number } {
  const brand = getBranding();
  const cw = canvasWidth(m);
  const width = PAD * 2 + LEFT_W + cw;
  const rows = m.tasks.slice(o.rowFrom, o.rowTo);
  const bodyRows = rows.length + 1; // +1 summary
  const tightHeight = chromeHeight() - ROW_H + bodyRows * ROW_H;
  const height = Math.max(tightHeight, o.height || 0);

  const x0 = PAD; // left pane x
  const cx0 = PAD + LEFT_W; // canvas x
  const yTitle = PAD;
  const yLegend = yTitle + TITLE_H;
  const yHeader = yLegend + LEGEND_H;
  const yRows = yHeader + TIER_TOP_H + TIER_BOT_H;
  const rowsH = bodyRows * ROW_H;
  const dateX = (day: number) => cx0 + (day - m.timelineStart) * m.pxPerDay;

  const out: string[] = [];
  const push = (s: string) => out.push(s);

  push(`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="${escXml(FONT)}">`);
  push(`<title>${escXml(`${m.project.name} — Gantt chart`)}</title>`);
  push(`<defs><clipPath id="gx-canvas"><rect x="${cx0}" y="${yHeader}" width="${cw}" height="${TIER_TOP_H + TIER_BOT_H + rowsH}"/></clipPath></defs>`);
  push(`<rect x="0" y="0" width="${width}" height="${height}" fill="#FFFFFF"/>`);

  // ── Title block
  const titleText = (m.project.code ? `${m.project.code} · ` : '') + m.project.name;
  push(`<text x="${x0}" y="${yTitle + 22}" font-size="20" font-weight="700" fill="${COLORS.text}">${escXml(truncateToWidth(titleText, width - PAD * 2 - 360, 20, true))}</text>`);
  const subBits = ['Gantt chart'];
  if (m.project.clientName) subBits.push(m.project.clientName);
  subBits.push(ZOOM_LABEL[m.zoom]);
  subBits.push(`Exported ${fmtShort(m.today)}`);
  if (m.filterNotes.length) subBits.push(m.filterNotes.join(', '));
  push(`<text x="${x0}" y="${yTitle + 44}" font-size="12" fill="${COLORS.muted}">${escXml(truncateToWidth(subBits.join('  ·  '), width - PAD * 2 - 360, 12))}</text>`);

  // Stats (right aligned)
  const s = m.summary;
  const statLines: string[] = [];
  if (s.span) statLines.push(`${fmtShort(s.span.start)} – ${fmtShort(s.span.end)} (${s.span.end - s.span.start + 1}d)`);
  const tail = [`${s.completed}/${s.total} completed (${s.pct}%)`];
  if (s.overdue) tail.push(`${s.overdue} overdue`);
  if (s.conflicts) tail.push(`${s.conflicts} conflict${s.conflicts === 1 ? '' : 's'}`);
  if (s.unscheduled) tail.push(`${s.unscheduled} unscheduled`);
  if (m.tasks.length !== s.total) tail.push(`showing ${m.tasks.length}`);
  statLines.push(tail.join(' · '));
  statLines.forEach((line, i) => {
    push(`<text x="${width - PAD}" y="${yTitle + 22 + i * 20}" text-anchor="end" font-size="${i === 0 ? 13 : 12}" font-weight="${i === 0 ? 600 : 400}" fill="${i === 0 ? COLORS.text : COLORS.muted}">${escXml(line)}</text>`);
  });

  // ── Legend
  const legend: Array<[string, string]> = [
    ['Completed', COLORS.done], ['In progress', COLORS.progress], ['In review', COLORS.review],
    ['To do', COLORS.todo], ['Overdue / blocked', COLORS.late], ['Today', COLORS.primary],
  ];
  let lx = x0;
  legend.forEach(([label, color]) => {
    if (label === 'Today') push(`<rect x="${lx}" y="${yLegend + 4}" width="2" height="12" fill="${color}"/>`);
    else push(`<rect x="${lx}" y="${yLegend + 5}" width="12" height="10" rx="2" fill="${color}"/>`);
    push(`<text x="${lx + 17}" y="${yLegend + 14}" font-size="11" fill="${COLORS.muted}">${escXml(label)}</text>`);
    lx += 17 + approxTextWidth(label, 11) + 18;
  });
  push(`<g transform="translate(${lx},${yLegend + 3})"><rect x="3" y="3" width="9" height="9" rx="1.5" transform="rotate(45 7.5 7.5)" fill="${COLORS.todo}"/></g>`);
  push(`<text x="${lx + 19}" y="${yLegend + 14}" font-size="11" fill="${COLORS.muted}">Milestone</text>`);
  lx += 19 + approxTextWidth('Milestone', 11) + 18;
  push(`<line x1="${lx}" y1="${yLegend + 10}" x2="${lx + 16}" y2="${yLegend + 10}" stroke="${COLORS.dep}" stroke-width="1.6"/>`);
  push(`<text x="${lx + 21}" y="${yLegend + 14}" font-size="11" fill="${COLORS.muted}">Dependency</text>`);

  // ── Header backgrounds + left pane column headers
  push(`<rect x="${x0}" y="${yHeader}" width="${LEFT_W + cw}" height="${TIER_TOP_H + TIER_BOT_H}" fill="${COLORS.headerBg}"/>`);
  const hy = yHeader + TIER_TOP_H + TIER_BOT_H - 9;
  push(`<text x="${x0 + 10}" y="${hy}" font-size="11" font-weight="600" fill="${COLORS.muted}">Task / Deliverable</text>`);
  push(`<text x="${x0 + COL_TASK + 6}" y="${hy}" font-size="11" font-weight="600" fill="${COLORS.muted}">Start</text>`);
  push(`<text x="${x0 + COL_TASK + COL_START + 6}" y="${hy}" font-size="11" font-weight="600" fill="${COLORS.muted}">Finish</text>`);
  push(`<text x="${x0 + LEFT_W - 8}" y="${hy}" text-anchor="end" font-size="11" font-weight="600" fill="${COLORS.muted}">Days</text>`);

  // ── Timeline header tiers + grid columns
  const gridCols: Array<{ x: number; w: number; weekend: boolean; border: boolean }> = [];
  const topCells: Array<{ x: number; w: number; label: string }> = [];
  const botCells: Array<{ x: number; w: number; label: string; weekend?: boolean; today?: boolean }> = [];
  const tStart = m.timelineStart;
  const tEnd = m.timelineEnd;
  const clampCell = (a: number, b: number) => {
    const cs = Math.max(a, tStart);
    const ce = Math.min(b, tEnd);
    return { x: dateX(cs), w: (ce - cs + 1) * m.pxPerDay };
  };

  if (m.zoom === 'quarter') {
    for (let yr = ymd(tStart).y; yr <= ymd(tEnd).y; yr++) {
      const c = clampCell(monthStart(yr, 0), monthStart(yr + 1, 0) - 1);
      topCells.push({ ...c, label: String(yr) });
    }
  } else {
    let cur = monthStart(ymd(tStart).y, ymd(tStart).m);
    while (cur <= tEnd) {
      const p = ymd(cur);
      const next = monthStart(p.y, p.m + 1);
      const c = clampCell(cur, next - 1);
      topCells.push({ ...c, label: `${SHORT_MONTHS[p.m]} ${p.y}` });
      cur = next;
    }
  }

  if (m.zoom === 'day') {
    for (let d = tStart; d <= tEnd; d++) {
      const wd = weekday(d);
      const weekend = wd === 0 || wd === 6;
      const x = dateX(d);
      botCells.push({ x, w: m.pxPerDay, label: `${ymd(d).d} ${WEEKDAY_INITIALS[wd]}`, weekend, today: d === m.today });
      gridCols.push({ x, w: m.pxPerDay, weekend, border: true });
    }
  } else if (m.zoom === 'week') {
    let w = tStart - ((weekday(tStart) + 6) % 7);
    while (w <= tEnd) {
      const c = clampCell(w, w + 6);
      botCells.push({ ...c, label: fmtCompact(w) });
      gridCols.push({ ...c, weekend: false, border: true });
      const sat = w + 5;
      const sun = w + 6;
      if (sat <= tEnd && sun >= tStart) gridCols.push({ ...clampCell(sat, sun), weekend: true, border: false });
      w += 7;
    }
  } else {
    let cur = monthStart(ymd(tStart).y, ymd(tStart).m);
    while (cur <= tEnd) {
      const p = ymd(cur);
      const next = monthStart(p.y, p.m + 1);
      const c = clampCell(cur, next - 1);
      botCells.push({ ...c, label: SHORT_MONTHS[p.m] });
      gridCols.push({ ...c, weekend: false, border: true });
      cur = next;
    }
  }

  push(`<g clip-path="url(#gx-canvas)">`);
  // weekend shading + gridlines across rows
  gridCols.forEach((c) => {
    if (c.weekend) push(`<rect x="${c.x}" y="${yRows}" width="${c.w}" height="${rowsH}" fill="${COLORS.weekend}"/>`);
  });
  gridCols.forEach((c) => {
    if (c.border) push(`<line x1="${c.x + c.w}" y1="${yHeader + TIER_TOP_H}" x2="${c.x + c.w}" y2="${yRows + rowsH}" stroke="${COLORS.border}" stroke-width="1"/>`);
  });
  topCells.forEach((c) => {
    push(`<line x1="${c.x + c.w}" y1="${yHeader}" x2="${c.x + c.w}" y2="${yHeader + TIER_TOP_H}" stroke="${COLORS.border}"/>`);
    if (c.w >= 24) {
      const lbl = truncateToWidth(c.label, c.w - 10, 11, true);
      push(`<text x="${c.x + 6}" y="${yHeader + 16}" font-size="11" font-weight="600" fill="${COLORS.text}">${escXml(lbl)}</text>`);
    }
  });
  botCells.forEach((c) => {
    if (c.today) push(`<rect x="${c.x}" y="${yHeader + TIER_TOP_H}" width="${c.w}" height="${TIER_BOT_H}" fill="#FDEBDD"/>`);
    else if (c.weekend) push(`<rect x="${c.x}" y="${yHeader + TIER_TOP_H}" width="${c.w}" height="${TIER_BOT_H}" fill="${COLORS.weekend}"/>`);
    const fs = m.zoom === 'day' ? 9.5 : 10;
    if (c.w >= approxTextWidth(c.label, fs) + 4) {
      push(`<text x="${c.x + c.w / 2}" y="${yHeader + TIER_TOP_H + 15}" text-anchor="middle" font-size="${fs}" fill="${c.weekend ? COLORS.faint : COLORS.muted}">${escXml(c.label)}</text>`);
    }
  });
  push(`</g>`);

  // Row separators (full width)
  for (let i = 0; i <= bodyRows; i++) {
    const y = yRows + i * ROW_H;
    push(`<line x1="${x0}" y1="${y}" x2="${cx0 + cw}" y2="${y}" stroke="${COLORS.border}" stroke-width="1"/>`);
  }
  push(`<line x1="${x0}" y1="${yHeader + TIER_TOP_H}" x2="${cx0 + cw}" y2="${yHeader + TIER_TOP_H}" stroke="${COLORS.border}"/>`);
  push(`<line x1="${x0}" y1="${yHeader}" x2="${cx0 + cw}" y2="${yHeader}" stroke="${COLORS.border}"/>`);
  // Left pane / column dividers
  [x0, x0 + COL_TASK, x0 + COL_TASK + COL_START, x0 + COL_TASK + COL_START + COL_END, cx0, cx0 + cw].forEach((x, i) => {
    const top = i === 0 || i >= 4 ? yHeader : yHeader + TIER_TOP_H;
    push(`<line x1="${x}" y1="${top}" x2="${x}" y2="${yRows + rowsH}" stroke="${i === 4 ? '#D6D3D1' : COLORS.border}" stroke-width="${i === 4 ? 1.5 : 1}"/>`);
  });

  // ── Summary row (row 0)
  const sy = yRows;
  push(`<rect x="${x0 + 0.5}" y="${sy + 0.5}" width="${LEFT_W - 1}" height="${ROW_H - 1}" fill="${COLORS.headerBg}"/>`);
  push(`<rect x="${x0 + 10}" y="${sy + ROW_H / 2 - 4}" width="8" height="8" rx="2" fill="${COLORS.primary}"/>`);
  push(`<text x="${x0 + 26}" y="${sy + ROW_H / 2 + 4}" font-size="12" font-weight="700" fill="${COLORS.text}">${escXml(truncateToWidth(titleText, COL_TASK - 34, 12, true))}</text>`);
  if (s.span) {
    push(`<text x="${x0 + COL_TASK + 6}" y="${sy + ROW_H / 2 + 4}" font-size="11" font-weight="600" fill="${COLORS.text}">${escXml(isoDay(s.span.start))}</text>`);
    push(`<text x="${x0 + COL_TASK + COL_START + 6}" y="${sy + ROW_H / 2 + 4}" font-size="11" font-weight="600" fill="${COLORS.text}">${escXml(isoDay(s.span.end))}</text>`);
    push(`<text x="${x0 + LEFT_W - 8}" y="${sy + ROW_H / 2 + 4}" text-anchor="end" font-size="11" font-weight="600" fill="${COLORS.text}">${s.span.end - s.span.start + 1}</text>`);
  }

  // ── Task rows (left pane)
  rows.forEach((t, i) => {
    const y = yRows + (i + 1) * ROW_H;
    const color = barColor(t);
    push(`<circle cx="${x0 + 14}" cy="${y + 16}" r="4" fill="${color}"/>`);
    const title = `${t.rowNo}. ${t.title}`;
    push(`<text x="${x0 + 26}" y="${y + 20}" font-size="12" font-weight="600" fill="${t.status === 'COMPLETED' ? COLORS.muted : COLORS.text}">${escXml(truncateToWidth(title, COL_TASK - 34, 12, true))}</text>`);
    const sub = `${t.assigneeName} · ${STATUS_LABELS[t.status] || t.status}${t.isOverdue ? ' (overdue)' : ''} · ${t.progressPct}%`;
    push(`<text x="${x0 + 26}" y="${y + 35}" font-size="10" fill="${COLORS.muted}">${escXml(truncateToWidth(sub, COL_TASK - 34, 10))}</text>`);
    const est = t.isInferred ? COLORS.faint : COLORS.text;
    if (t.start !== null && t.end !== null) {
      push(`<text x="${x0 + COL_TASK + 6}" y="${y + 26}" font-size="11" fill="${est}">${escXml(isoDay(t.start))}${t.isInferred && t.explicitStart === null ? '*' : ''}</text>`);
      push(`<text x="${x0 + COL_TASK + COL_START + 6}" y="${y + 26}" font-size="11" fill="${t.isOverdue ? COLORS.late : est}">${escXml(isoDay(t.end))}${t.isInferred && t.explicitDue === null ? '*' : ''}</text>`);
      push(`<text x="${x0 + LEFT_W - 8}" y="${y + 26}" text-anchor="end" font-size="11" fill="${COLORS.text}">${t.end - t.start + 1}</text>`);
    } else {
      push(`<text x="${x0 + COL_TASK + 6}" y="${y + 26}" font-size="11" font-style="italic" fill="${COLORS.faint}">Unscheduled</text>`);
    }
  });

  // ── Bars (clipped to canvas)
  push(`<g clip-path="url(#gx-canvas)">`);
  if (s.span) {
    const bx = dateX(s.span.start);
    const bw = Math.max(16, (s.span.end - s.span.start + 1) * m.pxPerDay);
    push(`<rect x="${bx}" y="${sy + 15}" width="${bw}" height="14" rx="3" fill="${COLORS.summaryTrack}"/>`);
    if (s.pct > 0) push(`<rect x="${bx}" y="${sy + 15}" width="${(bw * s.pct) / 100}" height="14" rx="3" fill="${COLORS.primary}"/>`);
    push(`<text x="${bx + bw + 8}" y="${sy + 26}" font-size="11" font-weight="600" fill="${COLORS.muted}">${s.pct}% complete</text>`);
  }

  const geom: Record<string, { left: number; right: number; cy: number }> = {};
  rows.forEach((t, i) => {
    if (t.start === null || t.end === null) return;
    const y = yRows + (i + 1) * ROW_H;
    const left = dateX(t.start);
    const days = Math.max(1, t.end - t.start + 1);
    const isMilestone = !t.isInferred && days === 1 && t.explicitStart !== null && t.explicitDue !== null;
    const color = barColor(t);
    if (isMilestone) {
      const cxm = left + m.pxPerDay / 2;
      const cym = y + ROW_H / 2;
      push(`<rect x="${cxm - 6.5}" y="${cym - 6.5}" width="13" height="13" rx="2" transform="rotate(45 ${cxm} ${cym})" fill="${color}"/>`);
      push(`<text x="${cxm + 14}" y="${cym + 4}" font-size="11" font-weight="600" fill="${COLORS.text}">${escXml(`${t.title} (${fmtCompact(t.end)})`)}</text>`);
      geom[t.id] = { left: cxm - 9, right: cxm + 9, cy: cym };
      return;
    }
    const w = Math.max(22, days * m.pxPerDay);
    geom[t.id] = { left, right: left + w, cy: y + ROW_H / 2 };
    const dash = t.isInferred ? ` stroke="${color}" stroke-dasharray="3 2" fill-opacity="0.82"` : '';
    push(`<rect x="${left}" y="${y + 9}" width="${w}" height="26" rx="6" fill="${color}"${dash}/>`);
    if (t.progressPct > 0) {
      push(`<rect x="${left}" y="${y + 9}" width="${(w * t.progressPct) / 100}" height="26" rx="6" fill="#FFFFFF" fill-opacity="0.22"/>`);
    }
    const label = t.title + (t.progressPct > 0 && t.status !== 'COMPLETED' ? ` · ${t.progressPct}%` : '');
    if (w >= 88) {
      push(`<text x="${left + 8}" y="${y + 26}" font-size="11" font-weight="600" fill="#FFFFFF">${escXml(truncateToWidth(label, w - 16, 11, true))}</text>`);
    } else {
      push(`<text x="${left + w + 8}" y="${y + 26}" font-size="11" font-weight="600" fill="${COLORS.text}">${escXml(truncateToWidth(label, 260, 11, true))}</text>`);
    }
  });

  // Dependency arrows (only between rows on this page)
  if (m.showDeps) {
    rows.forEach((t) => {
      if (!t.dependsOnTaskId) return;
      const from = geom[t.dependsOnTaskId];
      const to = geom[t.id];
      if (!from || !to) return;
      const pred = m.taskById[t.dependsOnTaskId];
      const conflict = pred && pred.end !== null && t.start !== null && t.start < pred.end;
      const sx = from.right;
      const syy = from.cy;
      const ex = to.left;
      const ey = to.cy;
      const dirY = ey >= syy ? 1 : -1;
      let d: string;
      if (ex >= sx + 14) {
        const mid = sx + Math.min(18, (ex - sx) / 2);
        d = `M ${sx} ${syy} L ${mid} ${syy} L ${mid} ${ey} L ${ex - 5} ${ey}`;
      } else {
        const bend = syy + dirY * (ROW_H * 0.48);
        d = `M ${sx} ${syy} L ${sx + 10} ${syy} L ${sx + 10} ${bend} L ${ex - 12} ${bend} L ${ex - 12} ${ey} L ${ex - 5} ${ey}`;
      }
      const col = conflict ? COLORS.conflict : COLORS.dep;
      push(`<path d="${d}" fill="none" stroke="${col}" stroke-width="${conflict ? 2 : 1.6}"${conflict ? ' stroke-dasharray="4 3"' : ''}/>`);
      push(`<polygon points="${ex - 6},${ey - 4} ${ex},${ey} ${ex - 6},${ey + 4}" fill="${col}"/>`);
    });
  }

  // Today line
  if (m.today >= tStart && m.today <= tEnd) {
    const tx = dateX(m.today) + m.pxPerDay / 2;
    push(`<line x1="${tx}" y1="${yHeader + TIER_TOP_H}" x2="${tx}" y2="${yRows + rowsH}" stroke="${COLORS.primary}" stroke-width="2"/>`);
    push(`<rect x="${tx - 18}" y="${yRows + 2}" width="36" height="13" rx="6.5" fill="${COLORS.primary}"/>`);
    push(`<text x="${tx}" y="${yRows + 12}" text-anchor="middle" font-size="9" font-weight="700" fill="#FFFFFF">Today</text>`);
  }
  push(`</g>`);

  // ── Footer: notes (left) + subtle watermark (right)
  const fy = height - PAD + 4;
  const notes: string[] = [];
  if (m.allTasks.some((t) => t.isInferred)) notes.push('* Estimated date (task has no explicit start or due date)');
  if (o.pageCount && o.pageCount > 1) notes.unshift(`Page ${o.pageNo} of ${o.pageCount}`);
  if (notes.length) {
    push(`<text x="${x0}" y="${fy}" font-size="9.5" fill="${COLORS.faint}">${escXml(notes.join('   ·   '))}</text>`);
  }
  if (o.includeWatermark) {
    push(`<a xlink:href="${escXml(brand.appUrl)}" href="${escXml(brand.appUrl)}" target="_blank">`);
    push(`<text x="${width - PAD}" y="${fy}" text-anchor="end" font-size="9.5" fill="${COLORS.faint}" fill-opacity="0.9">${escXml(brand.label)}</text>`);
    push(`</a>`);
  }

  push(`</svg>`);
  return { svg: out.join('\n'), width, height };
}

// ── PDF / raster via headless browser ────────────────────────────────────

const PAPER_MM: Record<'a4' | 'a3' | 'letter', { w: number; h: number }> = {
  a4: { w: 297, h: 210 },
  a3: { w: 420, h: 297 },
  letter: { w: 279.4, h: 215.9 },
};

export class GanttExportUnavailableError extends Error {}

function resolvePaper(m: GanttModel, requested?: string): 'a4' | 'a3' | 'letter' | 'fit' {
  const p = String(requested || 'auto').toLowerCase() as GanttPaper;
  if (p === 'a4' || p === 'a3' || p === 'letter' || p === 'fit') return p;
  const w = chartWidth(m);
  if (w <= 1900) return 'a4';
  if (w <= 2900) return 'a3';
  return 'fit';
}

async function renderPdf(m: GanttModel, paperOpt?: string): Promise<Buffer> {
  const brand = getBranding();
  const paper = resolvePaper(m, paperOpt);
  const width = chartWidth(m);
  const pages: Array<{ svg: string }> = [];
  let pageCss: string;

  if (paper === 'fit') {
    const r = renderSvg(m, { rowFrom: 0, rowTo: m.tasks.length, includeWatermark: false });
    pages.push({ svg: r.svg });
    pageCss = `@page { size: ${r.width}px ${r.height}px; margin: 0; } .page { width: ${r.width}px; height: ${r.height}px; }`;
  } else {
    const mm = PAPER_MM[paper];
    // Scale chart to page width; page height in chart pixels follows the aspect ratio
    const pageHpx = Math.floor(width * (mm.h / mm.w));
    const rowsPerPage = Math.max(1, Math.floor((pageHpx - chromeHeight()) / ROW_H));
    const total = Math.max(1, Math.ceil(m.tasks.length / rowsPerPage));
    for (let p = 0; p < total; p++) {
      const r = renderSvg(m, {
        rowFrom: p * rowsPerPage,
        rowTo: Math.min(m.tasks.length, (p + 1) * rowsPerPage),
        pageNo: p + 1,
        pageCount: total,
        height: pageHpx,
        includeWatermark: false,
      });
      pages.push({ svg: r.svg });
    }
    pageCss = `@page { size: ${mm.w}mm ${mm.h}mm; margin: 0; } .page { width: ${mm.w}mm; height: ${mm.h}mm; }`;
  }

  // Watermark rendered as HTML so it becomes a real, clickable PDF link annotation
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
    ${pageCss}
    html, body { margin: 0; padding: 0; background: #fff; }
    .page { position: relative; overflow: hidden; page-break-after: always; break-after: page; }
    .page:last-child { page-break-after: auto; break-after: auto; }
    .page svg { display: block; width: 100%; height: 100%; }
    .wm { position: absolute; right: 2.2%; bottom: 1.4%; font: 7.5pt ${FONT}; color: ${COLORS.faint}; text-decoration: none; letter-spacing: 0.01em; }
  </style></head><body>${pages
    .map(
      (pg) =>
        `<div class="page">${pg.svg.replace('<svg ', '<svg preserveAspectRatio="xMidYMin meet" ')}<a class="wm" href="${escXml(brand.appUrl)}">${escXml(brand.label)}</a></div>`
    )
    .join('')}</body></html>`;

  const buf = await pdfService.withBrowserPage(async (page) => {
    await page.setContent(html, { waitUntil: 'load', timeout: 20000 });
    await page.evaluateHandle('document.fonts.ready').catch(() => undefined);
    const pdf = await page.pdf({ printBackground: true, preferCSSPageSize: true, margin: { top: '0', right: '0', bottom: '0', left: '0' } });
    return Buffer.from(pdf);
  });
  if (!buf) throw new GanttExportUnavailableError('PDF rendering engine is not available on this server.');
  return buf;
}

async function renderRaster(m: GanttModel, type: 'png' | 'jpeg'): Promise<Buffer> {
  const r = renderSvg(m, { rowFrom: 0, rowTo: m.tasks.length, includeWatermark: true });
  // Crisp 2x output, reduced for very large charts to stay within browser limits
  const MAX_SIDE = 16000;
  const MAX_PIXELS = 60_000_000;
  let scale = 2;
  scale = Math.min(scale, MAX_SIDE / r.width, MAX_SIDE / r.height, Math.sqrt(MAX_PIXELS / (r.width * r.height)));
  scale = Math.max(0.5, scale);

  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0;background:#fff}svg{display:block}</style></head><body>${r.svg}</body></html>`;
  const buf = await pdfService.withBrowserPage(async (page) => {
    await page.setViewport({ width: Math.ceil(r.width), height: Math.ceil(r.height), deviceScaleFactor: scale });
    await page.setContent(html, { waitUntil: 'load', timeout: 20000 });
    await page.evaluateHandle('document.fonts.ready').catch(() => undefined);
    const shot = await page.screenshot({
      type,
      quality: type === 'jpeg' ? 92 : undefined,
      clip: { x: 0, y: 0, width: r.width, height: r.height },
      omitBackground: false,
    });
    return Buffer.from(shot);
  });
  if (!buf) throw new GanttExportUnavailableError('Image rendering engine is not available on this server.');
  return buf;
}

// ── Data formats ─────────────────────────────────────────────────────────

function taskRecord(m: GanttModel, t: GanttTask) {
  const pred = t.dependsOnTaskId ? m.taskById[t.dependsOnTaskId] : null;
  return {
    no: t.rowNo,
    task: t.title,
    status: STATUS_LABELS[t.status] || t.status,
    priority: t.priority,
    assignee: t.assigneeName,
    start: t.start,
    finish: t.end,
    durationDays: t.start !== null && t.end !== null ? t.end - t.start + 1 : null,
    progressPct: t.progressPct,
    dependsOn: pred ? (pred.rowNo ? `${pred.rowNo}. ${pred.title}` : pred.title) : '',
    estimatedHours: t.estimatedHours,
    actualHours: t.actualHours,
    overdue: t.isOverdue,
    scheduleSource: t.isUnscheduled ? 'Unscheduled' : t.isInferred ? 'Estimated' : 'Planned',
    conflict: !!(pred && pred.end !== null && t.start !== null && t.start < pred.end),
  };
}

const DATA_HEADERS = [
  '#', 'Task', 'Status', 'Priority', 'Assignee', 'Start', 'Finish', 'Duration (days)', 'Progress %',
  'Depends on', 'Est. hours', 'Actual hours', 'Overdue', 'Schedule', 'Dependency conflict',
];

function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? '' : String(v);
  // Neutralize spreadsheet formula injection from user-entered text
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function renderCsv(m: GanttModel): Buffer {
  const brand = getBranding();
  const lines: string[] = [DATA_HEADERS.map(csvCell).join(',')];
  m.tasks.forEach((t) => {
    const r = taskRecord(m, t);
    lines.push(
      [
        r.no, r.task, r.status, r.priority, r.assignee, isoDay(r.start), isoDay(r.finish), r.durationDays ?? '',
        r.progressPct, r.dependsOn, r.estimatedHours ?? '', r.actualHours ?? '', r.overdue ? 'Yes' : 'No',
        r.scheduleSource, r.conflict ? 'Yes' : 'No',
      ].map(csvCell).join(',')
    );
  });
  lines.push('');
  lines.push(csvCell(`Exported ${isoDay(m.today)} with ${brand.appName} (${brand.appUrl})`));
  return Buffer.from('﻿' + lines.join('\r\n') + '\r\n', 'utf8');
}

function renderXlsx(m: GanttModel): Buffer {
  const brand = getBranding();
  const toSerial = (day: number | null) => (day === null ? null : day + 25569); // Excel 1900 date system

  const ws: XLSX.WorkSheet = {};
  const put = (r: number, c: number, cell: XLSX.CellObject) => {
    ws[XLSX.utils.encode_cell({ r, c })] = cell;
  };

  DATA_HEADERS.forEach((h, c) => put(0, c, { t: 's', v: h }));
  m.tasks.forEach((t, i) => {
    const r = taskRecord(m, t);
    const row = i + 1;
    const vals: Array<unknown> = [
      r.no, r.task, r.status, r.priority, r.assignee, toSerial(r.start), toSerial(r.finish), r.durationDays,
      r.progressPct / 100, r.dependsOn, r.estimatedHours, r.actualHours, r.overdue ? 'Yes' : 'No', r.scheduleSource,
      r.conflict ? 'Yes' : 'No',
    ];
    vals.forEach((v, c) => {
      if (v === null || v === undefined || v === '') return;
      if (c === 5 || c === 6) put(row, c, { t: 'n', v: v as number, z: 'yyyy-mm-dd' });
      else if (c === 8) put(row, c, { t: 'n', v: v as number, z: '0%' });
      else if (typeof v === 'number') put(row, c, { t: 'n', v });
      else put(row, c, { t: 's', v: String(v) });
    });
  });
  const lastRow = m.tasks.length + 2;
  put(lastRow, 0, {
    t: 's',
    v: `Exported ${isoDay(m.today)} with ${brand.appName} · ${brand.host}`,
    l: { Target: brand.appUrl, Tooltip: brand.appName },
  });
  ws['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: lastRow, c: DATA_HEADERS.length - 1 } });
  ws['!cols'] = [6, 42, 13, 10, 22, 12, 12, 15, 11, 36, 10, 12, 9, 12, 18].map((wch) => ({ wch }));
  ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: Math.max(1, m.tasks.length), c: DATA_HEADERS.length - 1 } }) };

  const s = m.summary;
  const summaryRows: Array<[string, string | number]> = [
    ['Project', m.project.name],
    ['Code', m.project.code],
    ['Client', m.project.clientName],
    ['Status', m.project.status],
    ['Schedule start', s.span ? isoDay(s.span.start) : ''],
    ['Schedule finish', s.span ? isoDay(s.span.end) : ''],
    ['Duration (days)', s.span ? s.span.end - s.span.start + 1 : ''],
    ['Tasks', s.total],
    ['Completed', `${s.completed} (${s.pct}%)`],
    ['Overdue', s.overdue],
    ['Unscheduled', s.unscheduled],
    ['Dependency conflicts', s.conflicts],
    ['Filters applied', m.filterNotes.join('; ') || 'None'],
    ['Exported', isoDay(m.today)],
  ];
  const ws2 = XLSX.utils.aoa_to_sheet(summaryRows);
  const footRow = summaryRows.length + 1;
  ws2[XLSX.utils.encode_cell({ r: footRow, c: 0 })] = {
    t: 's',
    v: `Made with ${brand.appName} · ${brand.host}`,
    l: { Target: brand.appUrl, Tooltip: brand.appName },
  };
  ws2['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: footRow, c: 1 } });
  ws2['!cols'] = [{ wch: 22 }, { wch: 48 }];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Gantt tasks');
  XLSX.utils.book_append_sheet(wb, ws2, 'Project summary');
  wb.Props = {
    Title: `${m.project.name} — Gantt chart`,
    Subject: 'Project schedule export',
    Author: brand.appName,
    Company: brand.appName,
    Comments: `Exported with ${brand.appName} · ${brand.appUrl}`,
    CreatedDate: m.generatedAt,
  };
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx', compression: true }) as Buffer;
}

function renderJson(m: GanttModel): Buffer {
  const brand = getBranding();
  const s = m.summary;
  const payload = {
    project: {
      id: m.project.id,
      name: m.project.name,
      code: m.project.code || null,
      client: m.project.clientName || null,
      status: m.project.status || null,
      plannedStart: m.project.start !== null ? isoDay(m.project.start) : null,
      plannedEnd: m.project.end !== null ? isoDay(m.project.end) : null,
    },
    view: { zoom: m.zoom, filters: m.filterNotes, showDependencies: m.showDeps },
    summary: {
      scheduleStart: s.span ? isoDay(s.span.start) : null,
      scheduleEnd: s.span ? isoDay(s.span.end) : null,
      durationDays: s.span ? s.span.end - s.span.start + 1 : null,
      totalTasks: s.total,
      completedTasks: s.completed,
      completionPct: s.pct,
      overdueTasks: s.overdue,
      unscheduledTasks: s.unscheduled,
      dependencyConflicts: s.conflicts,
    },
    tasks: m.tasks.map((t) => {
      const r = taskRecord(m, t);
      return {
        id: t.id,
        no: r.no,
        title: t.title,
        description: t.description || null,
        status: t.status,
        priority: t.priority,
        assignee: t.assigneeId ? { id: t.assigneeId, name: t.assigneeName } : null,
        start: t.start !== null ? isoDay(t.start) : null,
        finish: t.end !== null ? isoDay(t.end) : null,
        durationDays: r.durationDays,
        scheduleSource: r.scheduleSource.toLowerCase(),
        progressPct: t.progressPct,
        dependsOnTaskId: t.dependsOnTaskId,
        dependencyConflict: r.conflict,
        overdue: t.isOverdue,
        estimatedHours: t.estimatedHours,
        actualHours: t.actualHours,
      };
    }),
    exportedAt: m.generatedAt.toISOString(),
    generator: { name: brand.appName, url: brand.appUrl },
  };
  return Buffer.from(JSON.stringify(payload, null, 2), 'utf8');
}

/** Count Mon–Fri days in [a, b]. */
function workingDays(a: number, b: number): number {
  let n = 0;
  for (let d = a; d <= b; d++) {
    const wd = weekday(d);
    if (wd !== 0 && wd !== 6) n++;
  }
  return Math.max(n, 1);
}

/**
 * Microsoft Project XML (MSPDI). Opens directly in MS Project (File › Open),
 * ProjectLibre, GanttProject and most schedulers. Tasks are exported as
 * manually-scheduled so dates land exactly as planned here.
 */
function renderMspdi(m: GanttModel): Buffer {
  const brand = getBranding();
  const s = m.summary;
  const dt = (day: number, end: boolean) => `${isoDay(day)}T${end ? '17:00:00' : '08:00:00'}`;
  const dur = (hours: number) => `PT${Math.round(hours)}H0M0S`;
  const projStart = s.span ? s.span.start : m.today;
  const projEnd = s.span ? s.span.end : m.today;

  const uidOf: Record<string, number> = {};
  m.tasks.forEach((t, i) => (uidOf[t.id] = i + 1));

  const resources: Array<{ uid: number; name: string; key: string }> = [];
  const resUid: Record<string, number> = {};
  m.tasks.forEach((t) => {
    if (t.assigneeId && !resUid[t.assigneeId]) {
      resUid[t.assigneeId] = resources.length + 1;
      resources.push({ uid: resources.length + 1, name: t.assigneeName, key: t.assigneeId });
    }
  });

  const x: string[] = [];
  x.push('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>');
  x.push(`<!-- Exported with ${escXml(brand.appName)} · ${escXml(brand.appUrl)} -->`);
  x.push('<Project xmlns="http://schemas.microsoft.com/project">');
  x.push('<SaveVersion>14</SaveVersion>');
  x.push(`<Name>${escXml(m.project.name)}.xml</Name>`);
  x.push(`<Title>${escXml(m.project.name)}</Title>`);
  x.push(`<Subject>${escXml(`Exported with ${brand.appName} · ${brand.host}`)}</Subject>`);
  x.push(`<Author>${escXml(brand.appName)}</Author>`);
  x.push(`<CreationDate>${m.generatedAt.toISOString().slice(0, 19)}</CreationDate>`);
  x.push('<ScheduleFromStart>1</ScheduleFromStart>');
  x.push(`<StartDate>${dt(projStart, false)}</StartDate>`);
  x.push(`<FinishDate>${dt(projEnd, true)}</FinishDate>`);
  x.push('<CalendarUID>1</CalendarUID>');
  x.push('<DefaultStartTime>08:00:00</DefaultStartTime><DefaultFinishTime>17:00:00</DefaultFinishTime>');
  x.push('<MinutesPerDay>480</MinutesPerDay><MinutesPerWeek>2400</MinutesPerWeek><DaysPerMonth>20</DaysPerMonth>');
  x.push('<DurationFormat>7</DurationFormat><WorkFormat>2</WorkFormat><NewTasksAreManual>1</NewTasksAreManual>');
  x.push(`<CurrentDate>${dt(m.today, false)}</CurrentDate>`);
  x.push('<Calendars><Calendar><UID>1</UID><Name>Standard</Name><IsBaseCalendar>1</IsBaseCalendar><WeekDays>');
  for (let d = 1; d <= 7; d++) {
    const working = d !== 1 && d !== 7;
    x.push(`<WeekDay><DayType>${d}</DayType><DayWorking>${working ? 1 : 0}</DayWorking>${working ? '<WorkingTimes><WorkingTime><FromTime>08:00:00</FromTime><ToTime>12:00:00</ToTime></WorkingTime><WorkingTime><FromTime>13:00:00</FromTime><ToTime>17:00:00</ToTime></WorkingTime></WorkingTimes>' : ''}</WeekDay>`);
  }
  x.push('</WeekDays></Calendar></Calendars>');

  x.push('<Tasks>');
  // UID 0 = project summary task
  x.push(`<Task><UID>0</UID><ID>0</ID><Name>${escXml(m.project.name)}</Name><Type>1</Type><IsNull>0</IsNull><OutlineNumber>0</OutlineNumber><OutlineLevel>0</OutlineLevel><Summary>1</Summary><Start>${dt(projStart, false)}</Start><Finish>${dt(projEnd, true)}</Finish><Duration>${dur(workingDays(projStart, projEnd) * 8)}</Duration><DurationFormat>7</DurationFormat><PercentComplete>${s.pct}</PercentComplete></Task>`);
  m.tasks.forEach((t) => {
    const uid = uidOf[t.id];
    const start = t.start ?? projStart;
    const end = t.end ?? start;
    const hours = workingDays(start, end) * 8;
    const isMilestone = !t.isInferred && t.start !== null && t.start === t.end && t.explicitStart !== null;
    const priority = { LOW: 300, MEDIUM: 500, HIGH: 700, URGENT: 900 }[t.priority] ?? 500;
    const notes = [t.description, t.isInferred ? 'Dates estimated (no explicit start/due date).' : '', t.isUnscheduled ? 'Unscheduled task.' : '']
      .filter(Boolean)
      .join('\n');
    x.push('<Task>');
    x.push(`<UID>${uid}</UID><ID>${uid}</ID><Name>${escXml(t.title)}</Name><Type>1</Type><IsNull>0</IsNull>`);
    x.push(`<WBS>${uid}</WBS><OutlineNumber>${uid}</OutlineNumber><OutlineLevel>1</OutlineLevel><Priority>${priority}</Priority>`);
    x.push(`<Start>${dt(start, false)}</Start><Finish>${dt(end, true)}</Finish>`);
    x.push(`<Duration>${dur(isMilestone ? 0 : hours)}</Duration><DurationFormat>7</DurationFormat>`);
    x.push(`<Manual>1</Manual><ManualStart>${dt(start, false)}</ManualStart><ManualFinish>${dt(end, true)}</ManualFinish><ManualDuration>${dur(isMilestone ? 0 : hours)}</ManualDuration>`);
    x.push(`<Milestone>${isMilestone ? 1 : 0}</Milestone><Summary>0</Summary><PercentComplete>${t.progressPct}</PercentComplete>`);
    if (t.estimatedHours != null) x.push(`<Work>${dur(t.estimatedHours)}</Work>`);
    if (t.actualHours != null) x.push(`<ActualWork>${dur(t.actualHours)}</ActualWork>`);
    x.push('<ConstraintType>0</ConstraintType><CalendarUID>-1</CalendarUID>');
    if (notes) x.push(`<Notes>${escXml(notes)}</Notes>`);
    if (t.dependsOnTaskId && uidOf[t.dependsOnTaskId]) {
      x.push(`<PredecessorLink><PredecessorUID>${uidOf[t.dependsOnTaskId]}</PredecessorUID><Type>1</Type><CrossProject>0</CrossProject><LinkLag>0</LinkLag><LagFormat>7</LagFormat></PredecessorLink>`);
    }
    x.push('</Task>');
  });
  x.push('</Tasks>');

  x.push('<Resources>');
  x.push('<Resource><UID>0</UID><ID>0</ID><Type>1</Type><IsNull>0</IsNull></Resource>');
  resources.forEach((r) => {
    x.push(`<Resource><UID>${r.uid}</UID><ID>${r.uid}</ID><Name>${escXml(r.name)}</Name><Type>1</Type><IsNull>0</IsNull><MaxUnits>1.00</MaxUnits><CalendarUID>1</CalendarUID></Resource>`);
  });
  x.push('</Resources>');

  x.push('<Assignments>');
  let aUid = 1;
  m.tasks.forEach((t) => {
    if (!t.assigneeId || !resUid[t.assigneeId]) return;
    x.push(`<Assignment><UID>${aUid++}</UID><TaskUID>${uidOf[t.id]}</TaskUID><ResourceUID>${resUid[t.assigneeId]}</ResourceUID><Units>1</Units></Assignment>`);
  });
  x.push('</Assignments>');
  x.push('</Project>');
  return Buffer.from(x.join('\n'), 'utf8');
}

// ── Public API ───────────────────────────────────────────────────────────

const FORMAT_META: Record<GanttExportFormat, { ext: string; mime: string }> = {
  pdf: { ext: 'pdf', mime: 'application/pdf' },
  png: { ext: 'png', mime: 'image/png' },
  jpeg: { ext: 'jpg', mime: 'image/jpeg' },
  svg: { ext: 'svg', mime: 'image/svg+xml; charset=utf-8' },
  xlsx: { ext: 'xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
  csv: { ext: 'csv', mime: 'text/csv; charset=utf-8' },
  json: { ext: 'json', mime: 'application/json; charset=utf-8' },
  mspdi: { ext: 'xml', mime: 'application/xml; charset=utf-8' },
};

function safeFilePart(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[^\w\s.-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .slice(0, 60) || 'project';
}

export async function exportGantt(
  project: any,
  tasks: any[],
  format: GanttExportFormat,
  opts: GanttExportOptions
): Promise<{ buffer: Buffer; filename: string; mime: string }> {
  const m = buildGanttModel(project, tasks, opts);
  const meta = FORMAT_META[format];
  const base = safeFilePart(m.project.code || m.project.name);
  const filename = `${base}-gantt-${isoDay(m.today)}${format === 'mspdi' ? '-msproject' : ''}.${meta.ext}`;

  let buffer: Buffer;
  switch (format) {
    case 'pdf':
      buffer = await renderPdf(m, opts.paper);
      break;
    case 'png':
    case 'jpeg':
      buffer = await renderRaster(m, format);
      break;
    case 'svg':
      buffer = Buffer.from(
        '<?xml version="1.0" encoding="UTF-8"?>\n' +
          renderSvg(m, { rowFrom: 0, rowTo: m.tasks.length, includeWatermark: true }).svg,
        'utf8'
      );
      break;
    case 'xlsx':
      buffer = renderXlsx(m);
      break;
    case 'csv':
      buffer = renderCsv(m);
      break;
    case 'json':
      buffer = renderJson(m);
      break;
    case 'mspdi':
      buffer = renderMspdi(m);
      break;
    default:
      throw new Error('Unsupported export format');
  }
  return { buffer, filename, mime: meta.mime };
}
