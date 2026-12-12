import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useDispatch } from 'react-redux';
import { useNavigate } from 'react-router-dom';
import { Ban, Flag, X } from 'lucide-react';
import { toast } from 'sonner';
import { resetFeed } from '../features/homeScreen/homeFeedSlice';
import api from '../services/api';

function SafetyDialog({ target, close }) {
  const dialog = useRef(null);
  const dispatch = useDispatch();
  const navigate = useNavigate();
  const [blocking, setBlocking] = useState(false);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const el = dialog.current;
    el.showModal();
    return () => el.close();
  }, []);

  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    setError('');
    setBusy(true);
    try {
      if (blocking) {
        await api.put('/api/safety/blocks/' + target.userId, {});
        dispatch(resetFeed());
        toast.success('Account blocked');
        navigate('/homeFeed', { replace: true });
      } else {
        const details = new FormData(event.currentTarget).get('details');
        await api.post('/api/safety/reports', { type: target.type, id: target.id, reason, details });
        toast.success('Report submitted');
      }
      close();
    } catch (err) {
      setError(err.response?.data?.message || 'Could not save. Please try again.');
      setBusy(false);
    }
  }

  return createPortal(
    <dialog ref={dialog} aria-label={blocking ? 'Block account' : 'Report ' + target.type}
      onCancel={event => { event.preventDefault(); if (!busy) close(); }}
      className="m-auto w-[calc(100%-2rem)] max-w-md rounded-lg p-5 text-gray-900 backdrop:bg-black/40">
      <form className="space-y-4" onSubmit={submit}>
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-lg font-semibold">{blocking ? 'Block account?' : 'Report ' + target.type}</h2>
          <button type="button" title="Close" disabled={busy} onClick={close}><X size={20} /></button>
        </div>
        <p className="break-words line-clamp-3 text-sm text-gray-600">{blocking ? target.name : target.label}</p>
        {blocking ? (
          <p className="text-sm">Neither of you can send new messages or trade proposals. Existing chats remain readable. You can unblock this account in Settings.</p>
        ) : (
          <>
            <label className="block text-sm font-medium">Reason
              <select required value={reason} onChange={event => setReason(event.target.value)}
                className="block w-full mt-1 border border-gray-300 rounded-lg p-3">
                <option value="">Choose a reason</option>
                <option value="spam">Spam</option>
                <option value="scam">Scam or misleading information</option>
                <option value="harassment">Harassment</option>
                <option value="unsafe">Unsafe content or behavior</option>
                <option value="other">Other</option>
              </select>
            </label>
            <label className="block text-sm font-medium">Details{reason !== 'other' && ' (optional)'}
              <textarea name="details" maxLength={1000} rows={4} required={reason === 'other'}
                className="block mt-1 w-full border border-gray-300 rounded-lg p-3" />
            </label>
          </>
        )}
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        <button disabled={busy} className={'w-full py-3 rounded-lg font-medium text-white disabled:opacity-50 ' +
          (blocking ? 'bg-red-700' : 'bg-blue-600')}>
          {busy ? 'Saving...' : blocking ? 'Confirm block' : 'Submit report'}
        </button>
        {target.userId && <button type="button" disabled={busy}
          className="flex items-center justify-center gap-2 w-full p-2 text-red-700"
          onClick={() => { setBlocking(!blocking); setError(''); }}>
          {blocking ? 'Cancel block' : <><Ban size={16} /> Block account</>}
        </button>}
      </form>
    </dialog>, document.body
  );
}

export function SafetyActions(props) {
  const [open, setOpen] = useState(false);
  const message = props.type === 'message';
  const title = 'Report ' + props.type + (props.userId ? ' or block account' : '');
  return (
    <>
      <button title={title} aria-label={title} type="button" onClick={() => setOpen(true)}
        className="p-2 rounded-lg text-gray-500 hover:text-red-700 hover:bg-gray-100">
        <Flag size={message ? 14 : 20} />
      </button>
      {open && <SafetyDialog target={props} close={() => setOpen(false)} />}
    </>
  );
}
