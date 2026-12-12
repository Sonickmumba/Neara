import { useSelector } from 'react-redux';
import { Navigate, useLocation } from 'react-router-dom';
import { isVerified, verificationState } from '../utils/verification';

export function RequirePhoneVerified({ children }) {
  const user = useSelector((state) => state.auth.user);
  const location = useLocation();

  if (!user) {
    return <Navigate to="/loginSignup" replace state={{ from: location }} />;
  }

  if (!isVerified(user)) {
    return (
      <Navigate
        to="/verifyPhone"
        replace
        state={verificationState(location)}
      />
    );
  }

  return children;
}
