import { ListingPromotion } from '../../../components/Promotions';
import { useState } from 'react';
import { useDispatch } from 'react-redux';
import { Pencil, Pause, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import apiClient from '../../../services/api';
import { resetFeed } from '../homeFeedSlice';

const fields = [
  ['title', 'Title', 5, 150],
  ['description', 'Description', 10, 2000],
  ['availability', 'Availability', 0, 200],
  ['trading_for', 'Looking for', 0, 300],
  ['location_label', 'Location', 0, 150],
];

export function ListingManager({ listing, refresh }) {
  const dispatch = useDispatch();
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);

  async function update(changes) {
    setBusy(true);
    try {
      await apiClient.put('/api/listings/' + listing.id, changes);
      dispatch(resetFeed());
      toast.success('Listing updated');
      setEditing(false);
      refresh();
    } catch (err) {
      toast.error(err.response?.data?.errors?.[0]?.message || err.response?.data?.message || 'Could not update listing');
    } finally {
      setBusy(false);
    }
  }

  if (['completed', 'reserved'].includes(listing.status)) return null;
  if (editing) {
    return (
      <form className="bg-white p-5 space-y-3 border-b border-gray-200" onSubmit={event => {
        event.preventDefault();
        const changes = Object.fromEntries(new FormData(event.currentTarget));
        // A hidden location is absent from the public listing. Preserve it on unrelated edits.
        if (!listing.location_label && !changes.location_label) delete changes.location_label;
        update(changes);
      }}>
        {fields.map(([key, label, min, max]) => {
          const Input = key === 'description' ? 'textarea' : 'input';
          return <label key={key} className="block text-sm font-medium">{label}
            <Input name={key} defaultValue={listing[key] || ''} minLength={min} maxLength={max}
              required={min > 0} rows={5} className="mt-1 p-2 w-full border border-gray-300 rounded-lg" />
          </label>;
        })}
        <div className="flex gap-4">
          <button disabled={busy} className="bg-blue-600 text-white rounded-lg px-4 py-2">Save changes</button>
          <button disabled={busy} type="button" onClick={() => setEditing(false)}>Cancel</button>
        </div>
      </form>
    );
  }
  return (
    <div className="p-5 bg-white border-b border-gray-200">
      {listing.status === 'active' && listing.expires_at && (
        <p className="text-sm text-gray-600 mb-3">Expires {new Date(listing.expires_at).toLocaleDateString()}</p>
      )}
      <div className="flex flex-wrap gap-4 text-blue-700 text-sm font-medium">
        <button disabled={busy} className="flex items-center gap-1" onClick={() => setEditing(true)}>
          <Pencil size={16} /> Edit
        </button>
        {listing.status === 'active' && <button disabled={busy} className="flex items-center gap-1"
          onClick={() => update({ status: 'cancelled' })}><Pause size={16} /> Pause</button>}
        <button disabled={busy} className="flex items-center gap-1" onClick={() => update({ status: 'active' })}>
          <RefreshCw size={16} /> {listing.status === 'cancelled' ? 'Resume' : 'Renew'} for 30 days
        </button>
      </div>
      {listing.status === 'active' && listing.promotion && <ListingPromotion listing={listing} refresh={refresh} />}
    </div>
  );
}
