import { useEffect, useState } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { useDispatch } from 'react-redux';
import { ArrowLeft, Check } from 'lucide-react';
import { toast } from 'sonner';
import api from '../../services/api';
import { mergeUser } from '../loginSignup/authSlice';
import { resetFeed } from '../homeScreen/homeFeedSlice';

export function FeedInterests() {
  const navigate = useNavigate();
  const { state } = useLocation();
  const dispatch = useDispatch();
  const [options, setOptions] = useState(null);
  const [error, setError] = useState(false);
  const [version, setVersion] = useState(0);
  const [saving, setSaving] = useState(false);
  const back = () => navigate(state?.fromSettings ? '/homeFeed/settings' : '/homeFeed', { replace: true });

  useEffect(() => {
    const controller = new AbortController();
    api.get('/api/users/interests', { signal: controller.signal })
      .then(({ data }) => { if (!controller.signal.aborted) setOptions(data.data); })
      .catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [version]);

  async function save() {
    setSaving(true);
    try {
      const interests = options.filter(option => option.selected).map(option => option.id);
      const { data } = await api.put('/api/users/interests', { interests });
      dispatch(mergeUser({ interests: data.data }));
      dispatch(resetFeed());
      toast.success('Interests updated');
      back();
    } catch (err) {
      setSaving(false);
      toast.error(err.response?.data?.message || 'Could not update interests.');
    }
  }

  return (
    <main className="min-h-screen bg-gray-50 pb-24">
      <header className="flex items-center gap-3 p-4 bg-white border-b">
        <button disabled={saving} title="Back" onClick={back}><ArrowLeft size={20} /></button>
        <h2>Feed interests</h2>
      </header>
      <div className="max-w-xl mx-auto p-4">
        {error ? <button className="text-blue-700" onClick={() => { setError(false); setVersion(n => n+1); }}>Retry</button>
          : !options && <p role="status">Loading interests...</p>}
        {options && (
          <fieldset disabled={saving} className="space-y-4">
            <legend className="text-sm text-gray-600">{options.filter(item => item.selected).length} selected</legend>
            <div className="grid sm:grid-cols-2 gap-2">
              {options.map(option => (
                <label key={option.id} className="cursor-pointer flex items-center justify-between gap-3 bg-white p-3 border rounded-lg">
                  <span>{option.name}</span>
                  <input type="checkbox" className="w-5 h-5 accent-blue-600 shrink-0" checked={option.selected}
                    onChange={() => setOptions(prev => prev.map(item =>
                      item.id === option.id ? { ...item, selected: !item.selected } : item))} />
                </label>
              ))}
            </div>
            <button onClick={save} className="flex items-center justify-center gap-2 bg-blue-600 text-white rounded-lg w-full py-3">
              <Check size={18} /> {saving ? 'Saving...' : 'Save interests'}
            </button>
          </fieldset>
        )}
      </div>
    </main>
  );
}
