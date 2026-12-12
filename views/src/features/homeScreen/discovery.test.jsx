import { it, expect, vi, beforeEach } from 'vitest';
import userEvent from '@testing-library/user-event';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { FeedInterests } from '../interest/FeedInterests';
import { Tabs } from './components/Tabs';
import { HomeSearchResult, ListingMatches } from './components/HomeSearchResult';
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

it('keeps direct matches ahead of newer recommendations across pages and resets on All', async () => {
  const store = makeStore();
  store.dispatch(setActiveTab('forYou'));
  const nextCursor = { ...cursor, beforeRank: 100, asOf: cursor.before };
  api.get.mockResolvedValueOnce({ data: {
    data: [{ ...item, recommendation_rank: 100, created_at: '2025-01-01' }], nextCursor,
  } });
  await store.dispatch(fetchHomeFeed());
  expect(store.getState().homeFeed.nextCursor).toEqual(nextCursor);
  api.get.mockResolvedValueOnce({ data: { data: [
    { ...item, id: '2', recommendation_rank: 30, created_at: '2025-12-01' },
  ] } });
  await store.dispatch(fetchHomeFeed({ cursor: nextCursor }));
  expect(api.get.mock.lastCall[0]).toBe('/api/listings/recommendations');
  expect(api.get.mock.lastCall[1].params).toMatchObject(nextCursor);
  expect(store.getState().homeFeed.ids).toEqual(['1','2']);
  store.dispatch(setActiveTab('all'));
  expect(store.getState().homeFeed.ids).toEqual([]);
  api.get.mockResolvedValueOnce({ data: { data: [] } });
  await store.dispatch(fetchHomeFeed());
  expect(api.get.mock.lastCall[0]).toBe('/api/listings');
});

it('offers personalized discovery only when signed in', () => {
  const onTabChange = vi.fn();
  const { rerender } = render(<Tabs activeTab="all" onTabChange={onTabChange} />);
  expect(screen.queryByText('For You')).not.toBeInTheDocument();
  rerender(<Tabs signedIn activeTab="all" onTabChange={onTabChange} />);
  fireEvent.click(screen.getByText('For You'));
  expect(onTabChange).toHaveBeenCalledWith('forYou');
});

it('updates account interests and invalidates the personalized feed', async () => {
  const store = makeStore();
  store.dispatch(setActiveTab('forYou'));
  api.get.mockResolvedValueOnce({ data: { data: [item] } });
  await store.dispatch(fetchHomeFeed());
  api.get.mockResolvedValueOnce({ data: { data: [
    { id: 'tech', name: 'Tech', selected: true },
    { id: 'food', name: 'Food', selected: false },
  ] } });
  api.put.mockResolvedValueOnce({ data: { data: [{ id: 'food' }] } });
  render(<Provider store={store}><MemoryRouter><FeedInterests /></MemoryRouter></Provider>);
  fireEvent.click(await screen.findByLabelText('Tech'));
  fireEvent.click(screen.getByLabelText('Food'));
  fireEvent.click(screen.getByText('Save interests'));
  await waitFor(() => expect(store.getState().homeFeed.status).toBe('idle'));
  expect(store.getState().homeFeed.activeTab).toBe('forYou');
  expect(api.put).toHaveBeenCalledWith('/api/users/interests', { interests: ['food'] });
});

it('scopes matches to the selected listing and shows the reason', async () => {
  api.get.mockResolvedValueOnce({ data: { data: [{ ...item, recommendation_reason: 'Matches: Guitar wanted' }] } });
  render(<Provider store={makeStore()}><MemoryRouter initialEntries={['/homeFeed/matches/abc']}>
    <Routes><Route path="/homeFeed/matches/:listingId" element={<ListingMatches />} /></Routes>
  </MemoryRouter></Provider>);
  await screen.findByText('Matches: Guitar wanted');
  expect(api.get.mock.calls[0][0]).toBe('/api/listings/recommendations');
  expect(api.get.mock.calls[0][1].params.listingId).toBe('abc');
});
