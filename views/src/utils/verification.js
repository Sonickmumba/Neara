export function isVerified(user) {
  return Boolean(user?.email_verified && user.phone_verified && user.phone);
}

export function verificationState(location) {
  return {
    returnTo: location.pathname + location.search + location.hash,
    returnState: location.state,
    allowSkip: false,
  };
}

export function safeReturnPath(value) {
  if (typeof value !== 'string' || !/^\/homeFeed(?:[/?#]|$)/.test(value)) return '/homeFeed';
  const url = new URL(value, window.location.origin);
  return /^\/homeFeed(?:\/|$)/.test(url.pathname)
    ? url.pathname + url.search + url.hash
    : '/homeFeed';
}
