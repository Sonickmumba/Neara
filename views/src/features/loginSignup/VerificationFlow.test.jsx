import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import auth from './authSlice';
import { RequirePhoneVerified } from '../../components/RequirePhoneVerified';
import { PhoneVerificationScreen } from './PhoneVerification';
import { safeReturnPath } from '../../utils/verification';
import apiClient from '../../services/api';

vi.mock('../../services/api', () => ({ default: { post: vi.fn() } }));

function Proposal() {
  const { state } = useLocation();
  return <div>{state.listingTitle} with {state.partnerName}</div>;
}

it('keeps the trade context through email and phone verification', async () => {
  const user = { id: 'user', email: 'buyer@example.org', phone: '+260970000001' };
  const store = configureStore({
    reducer: { auth },
    preloadedState: { auth: { user } },
  });
  apiClient.post.mockResolvedValueOnce({ data: { email: user.email } })
    .mockResolvedValueOnce({ data: { success: true } })
    .mockResolvedValueOnce({ data: { retryAfter: 60 } })
    .mockResolvedValueOnce({ data: { data: { user: { ...user, phone_verified: true, email_verified: true } } } });
  render(
    <Provider store={store}>
      <MemoryRouter initialEntries={[{
        pathname: '/homeFeed/trade-negotiation',
        state: { listingTitle: 'Guitar lessons', partnerName: 'Alex' },
      }]}>
        <Routes>
          <Route path="/verifyPhone" element={<PhoneVerificationScreen />} />
          <Route path="/homeFeed/trade-negotiation" element={<RequirePhoneVerified><Proposal /></RequirePhoneVerified>} />
        </Routes>
      </MemoryRouter>
    </Provider>
  );
  fireEvent.click(await screen.findByRole('button', { name: /send verification code/i }));
  fireEvent.change(await screen.findByLabelText('Verification Code'), { target: { value: '123456' } });
  fireEvent.click(screen.getByRole('button', { name: 'Verify Email' }));
  fireEvent.click(await screen.findByRole('button', { name: /send verification code/i }, { timeout: 2500 }));
  expect(screen.queryByText('Skip')).toBeNull();
  await screen.findByRole('heading', { name: 'Enter Verification Code' });
  const digits = screen.getAllByRole('textbox');
  expect(digits).toHaveLength(6);
  digits.forEach((digit) => fireEvent.change(digit, { target: { value: '1' } }));
  fireEvent.click(screen.getByRole('button', { name: 'Verify Phone Number' }));
  expect(await screen.findByText('Guitar lessons with Alex')).toBeInTheDocument();
});

it('keeps verification redirects in the home feed', () => {
  expect(safeReturnPath('/homeFeed/settings')).toBe('/homeFeed/settings');
  for (const path of ['//example.org', 'https://example.org', '/homeFeed/../loginSignup']) {
    expect(safeReturnPath(path)).toBe('/homeFeed');
  }
});

it('normalizes pasted mobile numbers and respects the server cooldown', async () => {
  const store = configureStore({
    reducer: { auth },
    preloadedState: { auth: { user: { id: 'user', email_verified: true } } },
  });
  apiClient.post.mockRejectedValueOnce({ response: {
    data: { message: 'Please wait before resending.', retryAfter: 42 },
  } });
  render(<Provider store={store}><MemoryRouter><PhoneVerificationScreen /></MemoryRouter></Provider>);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '+260 770 000 001' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send Verification Code' }));
  expect(await screen.findByText('Please wait before resending.')).toBeInTheDocument();
  expect(apiClient.post).toHaveBeenLastCalledWith('/api/auth/phone/send-code', { phone: '+260770000001' });
  expect(screen.getByRole('button', { name: /Try again in 42s/ })).toBeDisabled();
});
