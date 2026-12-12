import { createAsyncThunk } from '@reduxjs/toolkit';
import apiClient from '../../services/api';

export const fetchHomeFeed = createAsyncThunk(
  'homeFeed/fetchHomeFeed',
  async ({ cursor } = {}, { getState, signal, rejectWithValue }) => {
    const personalized = getState().homeFeed.activeTab === 'forYou';
    const type = { offers: 'offer', needs: 'need' }[getState().homeFeed.activeTab];
    try {
      const response = await apiClient.get(personalized ? '/api/listings/recommendations' : '/api/listings', {
        params: { type, ...cursor, ...(!personalized && !type && !cursor ? { sponsored: true } : {}) }, signal,
      });
      return response.data;
    } catch (err) {
      return rejectWithValue(err.response?.data?.message || 'Failed to load feed');
    }
  }
);
