import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  FileSpreadsheet,
  Loader2,
  PenLine,
  Terminal,
  XCircle,
} from 'lucide-react';
import type { AuditAction, ChangeSource, JobStatus } from '../types/pricing';

interface JobStatusBadgeProps {
  status: JobStatus;
  size?: 'sm' | 'md';
}

const JOB_STATUS_CONFIG: Record<
  JobStatus,
  {
    label: string;
    className: string;
    icon: React.ComponentType<{ className?: string }>;
    spin?: boolean;
  }
> = {
  PENDING: {
    label: 'Pending',
    className: 'bg-slate-100 text-slate-700 border-slate-300',
    icon: Clock,
  },
  PROCESSING: {
    label: 'Processing',
    className: 'bg-blue-50 text-blue-700 border-blue-200',
    icon: Loader2,
    spin: true,
  },
  COMPLETED: {
    label: 'Completed',
    className: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    icon: CheckCircle2,
  },
  PARTIAL_SUCCESS: {
    label: 'Partial Success',
    className: 'bg-amber-50 text-amber-800 border-amber-200',
    icon: AlertTriangle,
  },
  FAILED: {
    label: 'Failed',
    className: 'bg-rose-50 text-rose-700 border-rose-200',
    icon: XCircle,
  },
};

export function JobStatusBadge({ status, size = 'sm' }: JobStatusBadgeProps) {
  const cfg = JOB_STATUS_CONFIG[status];
  const Icon = cfg.icon;
  const paddingClass = size === 'md' ? 'px-3 py-1 text-xs' : 'px-2.5 py-0.5 text-xs';

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border font-medium whitespace-nowrap ${paddingClass} ${cfg.className}`}
    >
      <Icon className={`h-3.5 w-3.5 shrink-0 ${cfg.spin ? 'animate-spin' : ''}`} />
      {cfg.label}
    </span>
  );
}

interface SourceBadgeProps {
  source: ChangeSource;
}

const SOURCE_CONFIG: Record<
  ChangeSource,
  {
    label: string;
    className: string;
    icon: React.ComponentType<{ className?: string }>;
  }
> = {
  CSV_FEED: {
    label: 'CSV Feed',
    className: 'bg-sky-50 text-sky-700 border-sky-200',
    icon: FileSpreadsheet,
  },
  MANUAL_UI: {
    label: 'Manual UI',
    className: 'bg-indigo-50 text-indigo-700 border-indigo-200',
    icon: PenLine,
  },
  API: {
    label: 'API',
    className: 'bg-violet-50 text-violet-700 border-violet-200',
    icon: Terminal,
  },
};

export function SourceBadge({ source }: SourceBadgeProps) {
  const cfg = SOURCE_CONFIG[source];
  const Icon = cfg.icon;

  return (
    <span
      className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap ${cfg.className}`}
    >
      <Icon className="h-3 w-3 shrink-0" />
      {cfg.label}
    </span>
  );
}

interface ActionBadgeProps {
  action: AuditAction;
}

const ACTION_CONFIG: Record<AuditAction, { label: string; className: string }> = {
  CREATE: {
    label: 'Created',
    className: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  },
  UPDATE: {
    label: 'Updated',
    className: 'bg-indigo-50 text-indigo-700 border-indigo-200',
  },
  CSV_INSERT: {
    label: 'CSV Insert',
    className: 'bg-teal-50 text-teal-700 border-teal-200',
  },
  CSV_UPDATE: {
    label: 'CSV Update',
    className: 'bg-sky-50 text-sky-700 border-sky-200',
  },
};

export function ActionBadge({ action }: ActionBadgeProps) {
  const cfg = ACTION_CONFIG[action];
  return (
    <span
      className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[11px] font-semibold tracking-wide uppercase ${cfg.className}`}
    >
      {cfg.label}
    </span>
  );
}
