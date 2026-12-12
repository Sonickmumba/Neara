import { useEffect, useState } from 'react';
import { useDispatch } from 'react-redux';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import api from '../../services/api';
import { resetFeed } from '../homeScreen/homeFeedSlice';

function Review({ report, onDone }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const dispatch = useDispatch();
  async function submit(event) {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget));
    if (busy) return;
    setBusy(true);
    try {
      await api.patch('/api/safety/queue/' + report.id, values);
      dispatch(resetFeed());
      toast.success('Review saved');
      onDone();
    } catch (err) {
      setError(err.response?.data?.message || 'Could not save review.');
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit} className="space-y-3 p-4 border-b break-words">
      <h3 className="font-medium capitalize">{report.target_type} / {report.reason}</h3>
      <p className="text-sm text-gray-600">{report.subject_name || 'Deleted account'} · {new Date(report.created_at).toLocaleString()}</p>
      <p className="text-xs text-gray-500">Item: {report.target_id}</p>
      <blockquote className="whitespace-pre-wrap border-l-2 pl-3 max-h-48 overflow-auto">{report.evidence}</blockquote>
      {report.details && <p>Report: {report.details}</p>}
      {report.review_note && <p>Review: {report.review_note}</p>}
      <select required defaultValue="" name="decision" aria-label="Decision" className="w-full p-2 border rounded-lg">
        <option value="">Choose decision</option>
        {report.status === 'hidden' ? <option value="restore">Restore listing</option> : <>
          <option value="resolved">Resolve</option>
          <option value="dismissed">Dismiss</option>
          {report.target_type === 'listing' && <option value="hidden">Hide listing</option>}
        </>}
      </select>
      <textarea name="note" required maxLength={500} rows={2} aria-label="Review note"
        placeholder="Review note" className="w-full p-2 border rounded-lg" />
      {error && <p role="alert" className="text-red-700">{error}</p>}
      <button disabled={busy} className="px-4 py-2 bg-blue-600 text-white rounded-lg">Save decision</button>
    </form>
  );
}

function ReviewQueue() {
  const [status, setStatus] = useState('pending');
  const [page, setPage] = useState(1);
  const [version, setVersion] = useState(0);
  const [result, setResult] = useState(null);
  const refresh = () => { setResult(null); setVersion(n => n + 1); };

  useEffect(() => {
    const controller = new AbortController();
    api.get('/api/safety/queue', { params: { page, status }, signal: controller.signal })
      .then(({ data }) => { if (!controller.signal.aborted) setResult(data); })
      .catch(() => { if (!controller.signal.aborted) setResult({ error: true }); });
    return () => controller.abort();
  }, [page, status, version]);

  return (
    <section className="mt-6 bg-white">
      <div className="flex items-center justify-between p-4">
        <h2 className="font-semibold">Review queue</h2>
        <button title="Refresh queue" onClick={refresh}><RefreshCw size={18} /></button>
      </div>
      <div className="flex px-4 gap-4 border-b">
        {['pending','hidden'].map(value => (
          <button key={value} aria-pressed={status === value}
            onClick={() => { if (status !== value) { setResult(null); setStatus(value); setPage(1); } }}
            className={'py-3 capitalize ' + (status === value ? 'border-b-2 border-blue-600 text-blue-700' : 'text-gray-600')}>
            {value}
          </button>
        ))}
      </div>
      {!result && <p className="p-4">Loading...</p>}
      {result?.error && <p role="alert" className="p-4">Could not load queue.</p>}
      {result?.data?.length === 0 && <p className="p-4">No reports on this page.</p>}
      {result?.data?.map(report => <Review key={report.id} report={report} onDone={refresh} />)}
      {(page > 1 || result?.hasMore) && (
        <div className="flex gap-4 justify-center p-4">
          <button disabled={page === 1} title="Previous page" onClick={() => { setResult(null); setPage(page - 1); }}><ChevronLeft /></button>
          {page}
          <button disabled={!result?.hasMore} title="Next page" onClick={() => { setResult(null); setPage(page + 1); }}><ChevronRight /></button>
        </div>
      )}
    </section>
  );
}

export function SafetyPage() {
  const navigate = useNavigate();
  const dispatch = useDispatch();
  const [data, setData] = useState(null);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(null);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    api.get('/api/safety', { signal: controller.signal })
      .then(({ data }) => { if (!controller.signal.aborted) setData(data.data); })
      .catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [version]);

  async function unblock(id) {
    setBusy(id);
    try {
      await api.delete('/api/safety/blocks/' + id);
      dispatch(resetFeed());
      setData(prev => ({ ...prev, blocks: prev.blocks.filter(item => item.id !== id) }));
      toast.success('Account unblocked');
    } catch {
      toast.error('Could not unblock account.');
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="min-h-screen bg-gray-50 pb-24">
      <header className="flex items-center gap-3 bg-white p-4 border-b">
        <button title="Settings" onClick={() => navigate('/homeFeed/settings')}><ArrowLeft size={20} /></button>
        <h2>Safety</h2>
      </header>
      <main className="max-w-2xl mx-auto">
        {error ? <button className="p-4 text-blue-700" onClick={() => { setError(false); setVersion(n => n+1); }}>Retry</button>
          : !data && <p className="p-4">Loading...</p>}
        {data && <>
          <section className="bg-white divide-y mt-4">
            <h3 className="p-4 font-semibold">Blocked accounts</h3>
            {!data.blocks.length && <p className="p-4 text-gray-600">No blocked accounts.</p>}
            {data.blocks.map(user => (
              <div key={user.id} className="p-4 flex items-center justify-between gap-3">
                <span className="break-words min-w-0">{user.name}</span>
                <button className="text-blue-700" disabled={!!busy} onClick={() => unblock(user.id)}>Unblock</button>
              </div>
            ))}
          </section>
          <section className="bg-white divide-y mt-4">
            <h3 className="p-4 font-semibold">My recent reports</h3>
            {!data.reports.length && <p className="p-4 text-gray-600">No reports submitted.</p>}
            {data.reports.map(report => (
              <div key={report.id} className="p-4 flex items-center justify-between gap-3 text-sm capitalize">
                <div>{report.target_type} / {report.reason}
                  <div className="text-xs text-gray-500">{new Date(report.created_at).toLocaleString()}</div>
                </div>
                <span>{report.status === 'hidden' ? 'Listing hidden' : report.status}</span>
              </div>
            ))}
          </section>
          {data.moderator && <ReviewQueue />}
        </>}
      </main>
    </div>
  );
}
