import { createAsyncThunk } from '@reduxjs/toolkit';
import apiClient from '../../services/api';

export const fetchHomeFeed = createAsyncThunk(
  'homeFeed/fetchHomeFeed',
  async ({ cursor } = {}, { getState, signal, rejectWithValue }) => {
    const type = { offers: 'offer', needs: 'need' }[getState().homeFeed.activeTab];
    try {
      const response = await apiClient.get('/api/listings', {
        params: { type, ...cursor }, signal,
      });
      return response.data;
    } catch (err) {
      return rejectWithValue(err.response?.data?.message || 'Failed to load feed');
    }
  }
);
