import { beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { toast } from 'sonner';
import apiClient from '../../services/api';
import auth from './authSlice';
import { LoginSignup } from './LoginSignup';

vi.mock('../../services/api', () => ({ default: { post: vi.fn() } }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

const email = 'test@example.org';
const success = { data: { data: { user: { email, id: 'test' } } } };
const enter = (label, value) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const click = (name) => fireEvent.click(screen.getByRole('button', { name }));

beforeEach(() => {
  vi.resetAllMocks();
  render(
    <Provider store={configureStore({ reducer: { auth } })}>
      <MemoryRouter initialEntries={['/loginSignup']}>
        <Routes>
          <Route path="/loginSignup" element={<LoginSignup />} />
          <Route path="/homeFeed" element={<div>Home feed</div>} />
        </Routes>
      </MemoryRouter>
    </Provider>
  );
});

function submitSignup(password = 'Sample123') {
  click('Sign Up');
  enter('Full Name', 'Test User');
  enter('Email Address', email);
  enter('Password', password);
  enter('Confirm Password', password);
  click('Create Account');
}

async function verifySignup() {
  await screen.findByLabelText('Verification Code');
  enter('Verification Code', '123456');
  click('Verify Email');
}

it.each(['sample123', 'SAMPLE123', 'SampleOnly'])(
  'checks password composition before requesting a verification code (%s)',
  (password) => {
    submitSignup(password);
    expect(screen.getByText(/Include an uppercase letter/)).toBeInTheDocument();
    expect(apiClient.post).not.toHaveBeenCalled();
  }
);

it('verifies the code, creates one account and opens the feed', async () => {
  apiClient.post.mockResolvedValueOnce({ data: { email } })
    .mockResolvedValueOnce({ data: { success: true } })
    .mockResolvedValueOnce(success);
  submitSignup();
  await verifySignup();
  expect(await screen.findByText('Home feed')).toBeInTheDocument();
  expect(apiClient.post.mock.calls.map(([url]) => url)).toEqual([
    '/api/auth/send-verification', '/api/auth/verify-email', '/api/auth/register',
  ]);
  expect(toast.success).toHaveBeenCalledTimes(1);
  expect(toast.success).toHaveBeenCalledWith('Account created!');
});

it('shows the specific error once and retries a corrected form without a second code', async () => {
  apiClient.post.mockResolvedValueOnce({ data: { email } })
    .mockResolvedValueOnce({ data: { success: true } })
    .mockRejectedValueOnce({ response: { data: {
      message: 'Validation failed',
      errors: [{ field: 'name', message: 'Please correct your name' }],
    } } })
    .mockResolvedValueOnce(success);
  submitSignup();
  await verifySignup();
  expect(await screen.findByLabelText('Full Name')).toHaveValue('Test User');
  expect(toast.error).toHaveBeenCalledTimes(1);
  expect(toast.error).toHaveBeenCalledWith('Please correct your name');
  expect(toast.success).not.toHaveBeenCalled();
  enter('Full Name', 'Updated Name');
  click('Create Account');
  expect(await screen.findByText('Home feed')).toBeInTheDocument();
  expect(apiClient.post).toHaveBeenCalledTimes(4);
  expect(apiClient.post).toHaveBeenLastCalledWith('/api/auth/register',
    expect.objectContaining({ name: 'Updated Name', email }));
});

it('keeps login compatible with older passwords', async () => {
  apiClient.post.mockResolvedValueOnce(success);
  enter('Email Address', email);
  enter('Password', 'sample123');
  click('Sign In');
  expect(await screen.findByText('Home feed')).toBeInTheDocument();
});
