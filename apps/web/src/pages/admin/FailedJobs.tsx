import { useState } from 'react';
import { api, errorMessage } from '../../lib/api.ts';
import { useAsync } from '../../lib/use-async.ts';
import { formatDateTime } from '../../lib/format.ts';
import { useAuth } from '../../auth/AuthProvider.tsx';
import { Alert, AsyncView, Button, Card, EmptyState, PageHeader } from '../../components/ui.tsx';

type FailedJob = {
  queue: string;
  id: string;
  name: string;
  data: unknown;
  failedReason: string;
  attemptsMade: number;
  failedAt: string | null;
};

// Background jobs (emails, reminders, waitlist offers) that failed every
// retry. Nothing fails silently: they wait here until someone retries them.
export function FailedJobs() {
  const { timezone } = useAuth();
  const list = useAsync(
    (signal) => api<{ total: number; jobs: FailedJob[] }>('/api/admin/failed-jobs', { signal }),
    [],
  );
  const [message, setMessage] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  async function retry(job: FailedJob) {
    const key = `${job.queue}/${job.id}`;
    setBusy(key);
    setMessage(null);
    try {
      await api(`/api/admin/failed-jobs/${job.queue}/${encodeURIComponent(job.id)}/retry`, {
        method: 'POST',
      });
      setMessage({ kind: 'success', text: `Queued ${job.name} again.` });
      list.reload();
    } catch (err) {
      setMessage({ kind: 'error', text: errorMessage(err) });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div>
      <PageHeader
        title="Failed jobs"
        subtitle="Kept for 14 days. Jobs carry only ids, never personal details."
        actions={
          <Button variant="secondary" onClick={list.reload}>
            Refresh
          </Button>
        }
      />
      {message && (
        <div className="mb-4">
          <Alert kind={message.kind}>{message.text}</Alert>
        </div>
      )}
      <AsyncView
        state={list}
        isEmpty={(d) => d.jobs.length === 0}
        empty={
          <EmptyState title="No failed jobs">
            Every background job has succeeded (or is still retrying).
          </EmptyState>
        }
      >
        {(d) => (
          <>
            <p className="mb-3 text-sm text-slate-600">
              {d.total} failed in total (showing up to 50 per queue).
            </p>
            <ul className="space-y-3">
              {d.jobs.map((job) => (
                <li key={`${job.queue}/${job.id}`}>
                  <Card className="flex flex-wrap items-start justify-between gap-4">
                    <div className="min-w-0 flex-1 text-sm">
                      <p className="font-semibold">
                        {job.name}{' '}
                        <span className="font-normal text-slate-500">· {job.queue} queue</span>
                      </p>
                      <p className="mt-1 break-words text-red-700">{job.failedReason}</p>
                      <p className="mt-1 text-slate-500">
                        {job.attemptsMade} attempts
                        {job.failedAt && ` · last failed ${formatDateTime(job.failedAt, timezone)}`}
                      </p>
                      <pre className="mt-2 overflow-x-auto rounded bg-slate-50 p-2 text-xs text-slate-600">
                        {JSON.stringify(job.data)}
                      </pre>
                    </div>
                    <Button
                      variant="secondary"
                      busy={busy === `${job.queue}/${job.id}`}
                      onClick={() => retry(job)}
                    >
                      Retry
                    </Button>
                  </Card>
                </li>
              ))}
            </ul>
          </>
        )}
      </AsyncView>
    </div>
  );
}
