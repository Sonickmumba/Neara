import { useEffect, useRef, useState, useCallback } from 'react';
import { favoriteChanged } from '../features/homeScreen/homeFeedSlice';
import { useDispatch, useSelector } from 'react-redux';
import { useNavigate } from 'react-router-dom';
import apiClient from '../services/api';
import { toast } from 'sonner';

export function useFavoriteToggle({
  listingId,
  initialIsFavorited,
  onToggle,
  onError,
}) {
  const dispatch = useDispatch();
  const [isFavorited, setIsFavorited] = useState(initialIsFavorited ?? false);
  const [hasChecked, setHasChecked] = useState(false);
  const [isLoading, setIsLoading] = useState(false);

  const inFlightRef = useRef(false);
  // Use refs so the callbacks are always up-to-date without re-creating toggleFavorite
  const onToggleRef = useRef(onToggle);
  const onErrorRef = useRef(onError);
  useEffect(() => {
    onToggleRef.current = onToggle;
  }, [onToggle]);
  useEffect(() => {
    onErrorRef.current = onError;
  }, [onError]);
  const isLoggedIn = useSelector((state) => !!state.auth.user);
  const navigate = useNavigate();

  /* 🔍 Check favorite status on mount */
  useEffect(() => {
    let mounted = true;

    async function fetchStatus() {
      try {
        const res = await apiClient.get(`/api/favorites/check/${listingId}`);

        if (mounted) {
          setIsFavorited(res.data.data.isFavorited);
          setHasChecked(true);
        }
      } catch {
        // ignore auth errors; we just want the button to render
        if (mounted) setHasChecked(true);
      }
    }

    if (!isLoggedIn || typeof initialIsFavorited === 'boolean') {
      setIsFavorited(isLoggedIn && !!initialIsFavorited);
      setHasChecked(true);
    } else if (listingId) {
      fetchStatus();
    }

    return () => {
      mounted = false;
    };
  }, [listingId, initialIsFavorited, isLoggedIn]);

  /* 🔁 Toggle favorite */
  const toggleFavorite = useCallback(async () => {
    if (inFlightRef.current) return;

    // Check if user is logged in before proceeding
    if (!isLoggedIn) {
      navigate('/loginSignup');
      return;
    }

    const previousState = isFavorited;
    const nextState = !previousState;

    inFlightRef.current = true;
    setIsLoading(true);

    // 🚀 Optimistic update (without toast)
    setIsFavorited(nextState);
    onToggleRef.current?.(nextState);

    try {
      if (nextState) {
        await apiClient.post(`/api/favorites`, { listingId });
        // ✅ Show success toast ONLY after API succeeds
        toast.success('Added to favorites');
      } else {
        await apiClient.delete(`/api/favorites/${listingId}`);
        // ✅ Show success toast ONLY after API succeeds
        toast.success('Removed from favorites');
      }
      dispatch(favoriteChanged({ listingId, isFavorited: nextState }));
    } catch (err) {
      // ❌ Rollback optimistic update
      setIsFavorited(previousState);
      onErrorRef.current?.(previousState);

      if (err.response?.status === 401) {
        toast.error('Please log in to save favorites');
      } else {
        toast.error(
          err.response?.data?.message || 'Failed to update favorites'
        );
      }
      console.error('Favorite toggle error:', err);
    } finally {
      inFlightRef.current = false;
      setIsLoading(false);
    }
  }, [listingId, isFavorited, isLoggedIn, navigate, dispatch]);

  return {
    isFavorited,
    hasChecked,
    toggleFavorite,
    isLoading,
  };
}
