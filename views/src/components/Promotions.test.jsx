import { expect, it, vi, afterEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ListingPromotion, PromotionReview } from './Promotions';
import api from '../services/api';

vi.mock('../services/api', () => ({ default: { get: vi.fn(), post: vi.fn(), patch: vi.fn() } }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

const offer = { amount: 2500, days: 7, instructions: 'Fixture instructions' };
afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it('shows the quote before requesting and only offers cancellation while pending', async () => {
  const refresh = vi.fn();
  api.post.mockResolvedValue({});
  api.patch.mockResolvedValue({});
  const listing = { id: 'listing', promotion: offer };
  const { rerender } = render(<ListingPromotion listing={listing} refresh={refresh} />);
  fireEvent.click(screen.getByText('Promote listing'));
  expect(screen.getByText('ZMW 25.00 for 7 days')).toBeInTheDocument();
  expect(api.post).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Request promotion'));
  await waitFor(() => expect(refresh).toHaveBeenCalled());
  expect(api.post).toHaveBeenCalledWith('/api/promotions', { listingId: 'listing', amount: 2500, days: 7 });
  const latest = { id: 'request', status: 'pending', amount: 2500, days: 7 };
  rerender(<ListingPromotion listing={{ ...listing, promotion: { ...offer, amount: 3000, latest } }} refresh={refresh} />);
  expect(screen.getByText('ZMW 25.00 for 7 days')).toBeInTheDocument();
  expect(screen.getByText(offer.instructions)).toBeInTheDocument();
  expect(screen.queryByText('Request promotion')).toBeNull();
  fireEvent.click(screen.getByText('Cancel unpaid request'));
  await waitFor(() => expect(api.patch).toHaveBeenCalledWith('/api/promotions/request/cancel', {}));
});

it('requires explicit confirmation before recording payment', async () => {
  api.get.mockResolvedValueOnce({ data: { data: [{ ...offer, id: 'request', title: 'Example' }] } })
    .mockResolvedValueOnce({ data: { data: [] } });
  api.patch.mockResolvedValue({});
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
  render(<PromotionReview />);
  fireEvent.click(screen.getByText('Promotion payments'));
  fireEvent.change(await screen.findByLabelText('Verified payment reference'), { target: { value: 'ABC123' } });
  fireEvent.click(screen.getByText('Confirm payment'));
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(api.patch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Confirm payment'));
  await screen.findByText('No pending requests.');
  expect(api.patch).toHaveBeenCalledWith('/api/promotions/request/review', { decision: 'confirmed', reference: 'ABC123' });
});
