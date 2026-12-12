import { beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { SafetyActions } from './SafetyActions';
import { SafetyPage } from '../features/user/SafetyPage';
import homeFeed, { addListing } from '../features/homeScreen/homeFeedSlice';
import api from '../services/api';

vi.mock('../services/api', () => ({
  default: { post: vi.fn(), get: vi.fn(), put: vi.fn(), delete: vi.fn(), patch: vi.fn() },
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

beforeEach(() => {
  vi.resetAllMocks();
  const proto = HTMLDialogElement.prototype;
  // jsdom has a dialog element but lacks the native open/close methods.
  proto.showModal ??= function () { this.open = true; };
  proto.close ??= function () { this.open = false; };
});

function mount(ui) {
  const store = configureStore({ reducer: { homeFeed } });
  store.dispatch(addListing({ id: 'post' }));
  render(<Provider store={store}><MemoryRouter>{ui}</MemoryRouter></Provider>);
  return store;
}

it('reports only the selected message, keeps the form on failure and does not block', async () => {
  api.post.mockRejectedValueOnce({ response: { data: { message: 'Already pending' } } });
  mount(<SafetyActions type="message" id="msg" label="Message" />);
  fireEvent.click(screen.getByTitle('Report message'));
  fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'spam' } });
  fireEvent.click(screen.getByText('Submit report'));
  expect(await screen.findByRole('alert')).toHaveTextContent('Already pending');
  expect(api.post).toHaveBeenCalledWith('/api/safety/reports',
    { type: 'message', id: 'msg', reason: 'spam', details: '' });
  expect(api.put).not.toHaveBeenCalled();
});

it('blocks only after confirmation and clears cached listings', async () => {
  api.put.mockResolvedValue({});
  const store = mount(<SafetyActions type="listing" id="post" userId="seller" name="Seller" />);
  fireEvent.click(screen.getByTitle(/Report listing/));
  fireEvent.click(screen.getByText('Block account'));
  expect(api.put).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Confirm block'));
  await waitFor(() => expect(store.getState().homeFeed.ids).toEqual([]));
  expect(api.put).toHaveBeenCalledWith('/api/safety/blocks/seller', {});
  expect(api.post).not.toHaveBeenCalled();
});

it('allows unblocking without exposing the moderator queue', async () => {
  api.get.mockResolvedValue({ data: { data: { blocks: [{ id: 'seller', name: 'Seller' }], reports: [], moderator: false } } });
  api.delete.mockResolvedValue({});
  mount(<SafetyPage />);
  fireEvent.click(await screen.findByText('Unblock'));
  await screen.findByText('No blocked accounts.');
  expect(api.delete).toHaveBeenCalledWith('/api/safety/blocks/seller');
  expect(api.get).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('Review queue')).not.toBeInTheDocument();
});

it('submits a moderator decision and refreshes the queue', async () => {
  api.get.mockResolvedValueOnce({ data: { data: { blocks: [], reports: [], moderator: true } } })
    .mockResolvedValueOnce({ data: { data: [{ id: 'r', target_type: 'listing', status: 'pending', evidence: 'Test listing' }] } })
    .mockResolvedValueOnce({ data: { data: [] } });
  api.patch.mockResolvedValue({});
  mount(<SafetyPage />);
  await screen.findByText('Test listing');
  fireEvent.change(screen.getByLabelText('Decision'), { target: { value: 'hidden' } });
  fireEvent.change(screen.getByLabelText('Review note'), { target: { value: 'Spam' } });
  fireEvent.click(screen.getByText('Save decision'));
  await screen.findByText('No reports on this page.');
  expect(api.patch).toHaveBeenCalledWith('/api/safety/queue/r', { decision: 'hidden', note: 'Spam' });
});
