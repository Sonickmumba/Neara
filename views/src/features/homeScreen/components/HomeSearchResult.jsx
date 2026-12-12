import { useCallback, useEffect, useRef, useState } from 'react';
import { useSelector } from 'react-redux';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, BellPlus, Search, SlidersHorizontal, X } from 'lucide-react';
import { toast } from 'sonner';
import apiClient from '../../../services/api';
import { ListingPages } from './ListingPages';

export function ListingMatches() {
  const { listingId } = useParams();
  const navigate = useNavigate();
  const { state } = useLocation();
  return (
    <main className="bg-gray-50 min-h-screen pb-24">
      <header className="bg-white border-b flex gap-3 p-4 items-center sticky top-0 z-10">
        <button title="Back to listing" onClick={() => state?.title ? navigate(-1)
          : navigate('/homeFeed/listing-details/' + listingId)}><ArrowLeft size={20} /></button>
        <div className="min-w-0">
          <h2>Listing matches</h2>
          {state?.title && <p className="truncate text-sm text-gray-600">{state.title}</p>}
        </div>
      </header>
      <SearchResults key={listingId} listingId={listingId} />
    </main>
  );
}

function SearchResults({ search, type, category, radius, lat, lng, listingId }) {
  const [page, setPage] = useState({ listings: [], loading: true });
  const request = useRef();
  const load = useCallback(async cursor => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setPage(prev => ({ ...prev, loading: true, error: null }));
    try {
      const { data } = await apiClient.get(listingId ? '/api/listings/recommendations' : '/api/listings', {
        params: listingId ? { listingId, ...cursor } : { search, type, category, radius: radius || undefined, lat, lng, ...cursor },
        signal: controller.signal,
      });
      if (!controller.signal.aborted) {
        setPage(prev => ({
          listings: cursor ? [...prev.listings, ...data.data] : data.data,
          cursor: data.nextCursor,
          loading: false,
        }));
      }
    } catch (err) {
      if (!controller.signal.aborted) setPage(prev => ({
        ...prev, loading: false, error: err.response?.data?.message || 'Could not load listings.',
      }));
    }
  }, [search, type, category, radius, lat, lng, listingId]);

  useEffect(() => {
    const timer = setTimeout(() => load(), listingId ? 0 : 300);
    return () => {
      clearTimeout(timer);
      request.current?.abort();
    };
  }, [load, listingId]);

  if (listingId && !page.loading && !page.error && !page.listings.length) {
    return <p className="text-center text-gray-600 py-10">No matching listings yet.</p>;
  }
  return <ListingPages {...page} load={load} />;
}

const savedUrl = '/api/listings/saved-searches';
const label = ({ search, type, category, radius }) =>
  [search, type, category, radius && radius + ' km'].filter(Boolean).join(' / ');

function SavedSearches({ filters, apply, userId, hasLocation }) {
  const [items, setItems] = useState([]);
  const [busy, setBusy] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    apiClient.get(savedUrl, { signal: controller.signal })
      .then(({ data }) => setItems(data.data))
      .catch(() => { if (!controller.signal.aborted) toast.error('Could not load saved searches'); })
      .finally(() => setBusy(false));
    return () => controller.abort();
  }, [userId]);

  const change = async id => {
    setBusy(true);
    try {
      if (id) {
        await apiClient.delete(savedUrl + '/' + id);
        setItems(prev => prev.filter(item => item.id !== id));
      } else {
        const { data } = await apiClient.post(savedUrl, filters);
        setItems(prev => [data.data, ...prev]);
        toast.success('Search saved. Listing alerts are on.');
      }
    } catch (err) {
      toast.error(err.response?.data?.message || 'Could not update saved searches.');
    } finally {
      setBusy(false);
    }
  };

  const saved = items.some(item => Object.keys(filters).every(key => item[key] === filters[key]));
  return (
    <section className="px-4 pt-4 flex flex-wrap items-center gap-2 text-sm" aria-label="Saved searches">
      {label(filters) && !saved && (
        filters.radius && !hasLocation
          ? <span>A profile location is required for radius alerts.</span>
          : <button disabled={busy} onClick={() => change()} className="flex items-center gap-2 p-2 text-blue-700">
              <BellPlus size={18} /> Save search
            </button>
      )}
      {items.map(item => (
        <div key={item.id} className="flex items-center bg-blue-50 text-blue-800 rounded-lg max-w-full">
          <button className="p-2 truncate" title={label(item)} onClick={() => apply(item)}>{label(item)}</button>
          <button className="p-2" disabled={busy} onClick={() => change(item.id)}
            title={'Remove alert: ' + label(item)}><X size={16} /></button>
        </div>
      ))}
    </section>
  );
}

export function HomeSearchResult() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const user = useSelector(state => state.auth.user);
  const coords = useSelector(state => state.locationPermission?.coords);
  const hasLocation = user?.location_lat != null && user?.location_lng != null;
  const canFilter = hasLocation || (coords?.latitude != null && coords?.longitude != null);
  const [query, setQuery] = useState(() => params.get('search') || '');
  const filters = {
    search: query.trim(), type: params.get('type') || '', category: params.get('category') || '',
    radius: Number(params.get('radius')) || 0,
  };
  const showFilters = params.has('filters');
  const update = changes => {
    const next = new URLSearchParams(params);
    if ('search' in changes) setQuery(changes.search);
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    setParams(next, { replace: true });
  };

  return (
    <div className="min-h-screen bg-gray-50 pb-24">
      <header className="bg-white border-b border-gray-200 sticky top-0 z-10 p-4 space-y-3">
        <div className="flex items-center gap-2">
          <button title="Home" onClick={() => navigate('/homeFeed')} className="p-2"><ArrowLeft size={20} /></button>
          <h2 className="flex-1">Search</h2>
          {label(filters) && <button className="text-blue-700 text-sm" onClick={() => update({ search: '', type: '', category: '', radius: 0, filters: null })}>Clear all</button>}
        </div>
        <div className="flex gap-2">
          <div className="flex-1 relative min-w-0">
            <Search className="absolute left-3 top-3 text-gray-400" size={20} />
            <input type="search" aria-label="Search listings" maxLength={150} value={query}
              onChange={e => update({ search: e.target.value })} placeholder="Search listings..."
              className="w-full pl-10 pr-3 py-3 border border-gray-300 rounded-lg" autoFocus={!showFilters} />
          </div>
          <button title="Filters" aria-expanded={showFilters} onClick={() => update({ filters: showFilters ? null : 1 })}
            className="p-3 bg-blue-50 text-blue-700 rounded-lg"><SlidersHorizontal size={20} /></button>
        </div>
        {showFilters ? (
          <div className="grid grid-cols-3 gap-2 text-sm">
            {Object.entries({ type: ['offer', 'need'], category: ['goods', 'skills', 'services'], radius: [1,5,10,25,50] })
              .map(([key, options]) => (
                <label key={key} className="capitalize">{key}
                  <select className="mt-1 w-full border border-gray-300 p-2 rounded-lg capitalize"
                    value={filters[key] || ''} onChange={e => update({ [key]: e.target.value })}>
                    <option value="">Any</option>
                    {options.map(value => <option key={value} value={value} disabled={key === 'radius' && !canFilter}>
                      {key === 'radius' ? value + ' km' : value}
                    </option>)}
                  </select>
                </label>
              ))}
            {!canFilter && <button className="col-span-3 text-blue-700" onClick={() => navigate('/location')}>Set location for distance filters</button>}
          </div>
        ) : <p className="text-sm text-gray-600">{label({ ...filters, search: '' })}</p>}
      </header>
      {user && <SavedSearches key={user.id} userId={user.id} filters={filters} hasLocation={hasLocation}
        apply={({ search, type, category, radius }) => update({ search, type, category, radius })} />}
      <SearchResults key={JSON.stringify(filters)} {...filters}
        lat={hasLocation ? undefined : coords?.latitude} lng={hasLocation ? undefined : coords?.longitude} />
    </div>
  );
}
