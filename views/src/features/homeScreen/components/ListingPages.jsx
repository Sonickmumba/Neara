import { useEffect, useRef } from 'react';
import { ListingsFeed } from './ListingsFeed';

export function ListingPages({ listings, loading, error, cursor, load }) {
  const button = useRef(null);
  useEffect(() => {
    if (!cursor || loading || error || !window.IntersectionObserver) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        observer.disconnect();
        load(cursor);
      }
    }, { rootMargin: '240px' });
    observer.observe(button.current);
    return () => observer.disconnect();
  }, [load, loading, error, cursor]);

  return (
    <div className="px-4 py-4 space-y-4">
      {(listings.length > 0 || (!loading && !error)) && <ListingsFeed listings={listings} />}
      {loading && <p role="status" className="text-center text-gray-600">Loading listings...</p>}
      {error && <p role="alert" className="text-center text-red-700">{error}</p>}
      {!loading && (cursor || error) && (
        <button ref={button} onClick={() => load(cursor)} className="w-full py-3 font-medium text-blue-700">
          {error ? 'Retry' : 'Load more'}
        </button>
      )}
    </div>
  );
}
