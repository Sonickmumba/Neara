import { useState } from 'react';
import { Megaphone, ReceiptText, ChevronDown } from 'lucide-react';
import { toast } from 'sonner';
import api from '../services/api';

const price = item => 'ZMW ' + (item.amount / 100).toFixed(2) + ' for ' + item.days + (item.days === 1 ? ' day' : ' days');

export function ListingPromotion({ listing, refresh }) {
  const { latest, amount, days, instructions } = listing.promotion;
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const pending = latest?.status === 'pending';
  const active = latest?.status === 'confirmed';

  async function update() {
    setBusy(true);
    try {
      if (pending) await api.patch('/api/promotions/' + latest.id + '/cancel', {});
      else await api.post('/api/promotions', { listingId: listing.id, amount, days });
      toast.success(pending ? 'Request cancelled' : 'Promotion requested');
      refresh();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Unable to update promotion');
    } finally {
      setBusy(false);
    }
  }

  return <div className="mt-4 pt-4 border-t text-sm">
    <button className="flex items-center gap-2 text-blue-700 font-medium py-1" aria-expanded={open}
      onClick={() => setOpen(!open)}>
      <Megaphone size={17} />
      {active ? 'Promotion active' : pending ? 'Payment pending' : 'Promote listing'}
      <ChevronDown size={16} className={open ? 'rotate-180' : ''} />
    </button>
    {(open || pending) && <div className="mt-2 space-y-2 text-gray-700 break-words">
      {active ? <p>Promoted until {new Date(latest.ends_at).toLocaleString()}</p> : <>
        {latest?.status === 'rejected' && <p>Previous request declined.</p>}
        <p className="font-medium">{price(pending ? latest : listing.promotion)}</p>
        <p>Rotating sponsored placement on the All feed after payment confirmation. Only active listings appear.</p>
        {pending ? <>
          <p className="whitespace-pre-wrap">{instructions}</p>
          <p>Request ID: <span className="font-mono break-all">{latest.id}</span></p>
          <p>Already paid? Keep this request open for review.</p>
        </> : <p>No automatic charge. Payment instructions follow your request.</p>}
        <button className="font-medium text-blue-700 py-2 disabled:opacity-50" disabled={busy}
          onClick={update}>{pending ? 'Cancel unpaid request' : 'Request promotion'}</button>
      </>}
    </div>}
  </div>;
}

export function PromotionReview() {
  const [items, setItems] = useState(null);
  const [busy, setBusy] = useState(false);
  async function load() {
    setBusy(true);
    try {
      const { data } = await api.get('/api/promotions');
      setItems(data.data);
    } catch {
      toast.error('Unable to load requests');
    } finally {
      setBusy(false);
    }
  }

  async function review(item, decision, reference) {
    if (!window.confirm(decision === 'confirmed' ? 'Confirm receipt of ' + price(item) + ' and activate placement?' : 'Reject this promotion request?')) return;
    setBusy(true);
    try {
      await api.patch('/api/promotions/' + item.id + '/review', { decision, reference });
      toast.success(decision === 'confirmed' ? 'Promotion active' : 'Request rejected');
      await load();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Review failed');
    } finally {
      setBusy(false);
    }
  }

  return <section className="bg-white border-y p-5">
    <button className="flex gap-2 items-center font-medium w-full" disabled={busy}
      aria-expanded={!!items} onClick={() => items ? setItems(null) : load()}>
      <ReceiptText size={20} /> Promotion payments <ChevronDown size={18} className="ml-auto" />
    </button>
    {items?.length === 0 && <p className="pt-3 text-sm">No pending requests.</p>}
    {items?.map(item => <form className="mt-4 pt-4 border-t space-y-2 text-sm" key={item.id}
      onSubmit={e => {
        e.preventDefault();
        review(item, 'confirmed', new FormData(e.currentTarget).get('reference'));
      }}>
      <p className="font-medium break-words">{item.title || 'Listing unavailable'} · {item.name}</p>
      <p>{price(item)} · {new Date(item.created_at).toLocaleDateString()}</p>
      <p className="font-mono break-all">{item.id}</p>
      <label className="block">Verified payment reference
        <input name="reference" required minLength={4} maxLength={100} autoComplete="off"
          className="block mt-1 border border-gray-300 p-2 rounded-lg w-full" />
      </label>
      <div className="flex flex-wrap gap-4">
        <button disabled={busy || !item.title} className="text-blue-700 py-2 font-medium disabled:opacity-50">Confirm payment</button>
        <button disabled={busy} type="button" className="text-red-700 py-2"
          onClick={() => review(item, 'rejected')}>Reject</button>
      </div>
    </form>)}
  </section>;
}
