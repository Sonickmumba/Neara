import { it, expect, vi, beforeEach } from 'vitest';
import userEvent from '@testing-library/user-event';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { MemoryRouter } from 'react-router-dom';
import { HomeSearchResult } from './components/HomeSearchResult';
import { ListingManager } from './components/ListingManager';
import homeFeed, { setActiveTab } from './homeFeedSlice';
import { fetchHomeFeed } from './homeFeedThunks';
import api from '../../services/api';

vi.mock('../../services/api', () => ({
  default: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const item = { id: '1', title: 'Lessons', type: 'offer', category: 'skills',
  description: 'Guitar for beginners', is_favorited: false, status: 'active' };
const cursor = { before: '2025-12-12 14:01:00.000123', beforeId: '1' };
const auth = () => ({ user: { id: 'me', location_lat: -15, location_lng: 28 } });
const makeStore = () => configureStore({ reducer: { homeFeed, auth } });
beforeEach(() => vi.resetAllMocks());

it('appends pages, ignores duplicates and discards stale responses after a tab change', async () => {
  const store = makeStore();
  api.get.mockResolvedValueOnce({ data: { data: [item], nextCursor: cursor } });
  await store.dispatch(fetchHomeFeed());
  api.get.mockResolvedValueOnce({ data: { data: [item, { ...item, id: '2' }] } });
  await store.dispatch(fetchHomeFeed({ cursor }));
  expect(store.getState().homeFeed.ids).toEqual(['1', '2']);
  api.get.mockResolvedValueOnce({ data: { data: [item] } });
  const previous = store.dispatch(fetchHomeFeed());
  store.dispatch(setActiveTab('needs'));
  await previous;
  expect(store.getState().homeFeed.ids).toEqual([]);
  api.get.mockResolvedValueOnce({ data: { data: [] } });
  await store.dispatch(fetchHomeFeed());
  expect(api.get.mock.lastCall[1].params.type).toBe('need');
});

it('uses server filters, loads more without per-card requests and saves/removes a search', async () => {
  const filters = { search: 'guitar', radius: 5, type: 'offer', category: 'skills' };
  api.get.mockResolvedValueOnce({ data: { data: [] } })
    .mockResolvedValueOnce({ data: { data: [item], nextCursor: cursor } })
    .mockResolvedValueOnce({ data: { data: [{ ...item, id: '2', title: 'More lessons' }] } });
  api.post.mockResolvedValueOnce({ data: { data: { ...filters, id: 'saved' } } });
  api.delete.mockResolvedValueOnce({});
  render(<Provider store={makeStore()}><MemoryRouter initialEntries={['/homeFeed/search?filters=1&type=offer&category=skills&radius=5']}>
    <HomeSearchResult />
  </MemoryRouter></Provider>);
  const input = screen.getByLabelText('Search listings');
  await userEvent.setup({ delay: null }).type(input, 'guitar');
  expect(input).toHaveValue('guitar');
  await screen.findByText('Lessons');
  expect(api.get.mock.calls[1][1].params).toMatchObject(filters);
  fireEvent.click(screen.getByText('Load more'));
  await screen.findByText('More lessons');
  expect(screen.getByText('Lessons')).toBeInTheDocument();
  expect(api.get).toHaveBeenCalledTimes(3);
  expect(api.get.mock.lastCall[1].params).toMatchObject({ ...filters, ...cursor });
  fireEvent.click(screen.getByText('Save search'));
  expect(api.post).toHaveBeenCalledWith('/api/listings/saved-searches', filters);
  fireEvent.click(await screen.findByTitle(/Remove alert/));
  await screen.findByText('Save search');
  expect(api.delete).toHaveBeenCalledWith('/api/listings/saved-searches/saved');
});

it('edits structured details without clearing a hidden location', async () => {
  const refresh = vi.fn();
  api.put.mockResolvedValueOnce({});
  render(<Provider store={makeStore()}><ListingManager listing={item} refresh={refresh} /></Provider>);
  fireEvent.click(screen.getByText('Edit'));
  fireEvent.change(screen.getByLabelText('Availability'), { target: { value: 'Saturday' } });
  fireEvent.click(screen.getByText('Save changes'));
  await waitFor(() => expect(refresh).toHaveBeenCalled());
  expect(api.put.mock.lastCall[1].availability).toBe('Saturday');
  expect(api.put.mock.lastCall[1]).not.toHaveProperty('location_label');
});
