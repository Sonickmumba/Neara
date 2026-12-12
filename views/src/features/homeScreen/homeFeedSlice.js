import { fetchHomeFeed } from './homeFeedThunks';
import { createSlice, createEntityAdapter } from '@reduxjs/toolkit';

export const homeFeedAdapter = createEntityAdapter({
  selectId: (listing) => listing.id ?? listing._id,
  sortComparer: (a, b) => {
    const rank = (b.recommendation_rank ?? 0) - (a.recommendation_rank ?? 0);
    if (rank) return rank;
    // Keep chronological feeds and ties newest first.
    const aTime = a?.created_at ? new Date(a.created_at).getTime() : 0;
    const bTime = b?.created_at ? new Date(b.created_at).getTime() : 0;
    return bTime - aTime;
  },
});

const initialState = homeFeedAdapter.getInitialState({
  status: 'idle',
  error: null,
  nextCursor: null,
  activeTab: 'all',
});

const homeFeedSlice = createSlice({
  name: 'homeFeed',
  initialState,
  reducers: {
    setActiveTab(state, action) {
      if (state.activeTab !== action.payload) return { ...initialState, activeTab: action.payload };
    },
    favoriteChanged(state, { payload }) {
      const item = state.entities[payload.listingId];
      if (state.sponsored?.id === payload.listingId) state.sponsored.is_favorited = payload.isFavorited;
      if (item) item.is_favorited = payload.isFavorited;
    },
    addListing(state, action) {
      homeFeedAdapter.upsertOne(state, action.payload);
    },
    resetFeed(state) {
      return { ...initialState, activeTab: state.activeTab };
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase('auth/logout', () => initialState)
      .addCase('auth/loginUser/fulfilled', () => initialState)
      .addCase('auth/registerUser/fulfilled', () => initialState)
      .addCase(fetchHomeFeed.pending, (state, action) => {
        state.requestId = action.meta.requestId;
        state.status = 'loading';
        state.error = null;
        if (!action.meta.arg?.cursor) state.nextCursor = null;
      })
      .addCase(fetchHomeFeed.fulfilled, (state, action) => {
        if (state.requestId !== action.meta.requestId) return;
        state.status = 'succeeded';
        if (action.meta.arg?.cursor) homeFeedAdapter.upsertMany(state, action.payload.data);
        else {
          homeFeedAdapter.setAll(state, action.payload.data);
          state.sponsored = action.payload.sponsored ?? null;
        }
        state.nextCursor = action.payload.nextCursor ?? null;
      })
      .addCase(fetchHomeFeed.rejected, (state, action) => {
        if (state.requestId !== action.meta.requestId) return;
        state.status = 'failed';
        state.error = action.payload;
      });
  },
});

export const { setActiveTab, addListing, resetFeed, favoriteChanged } = homeFeedSlice.actions;
export default homeFeedSlice.reducer;
