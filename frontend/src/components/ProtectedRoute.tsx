import { useState } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';

interface ProtectedRouteProps {
  children: React.ReactNode;
}

export default function ProtectedRoute({ children }: ProtectedRouteProps) {
  const { isAuthenticated, isLoading } = useAuth();
  const location = useLocation();
  // True once this mount has served an authenticated render. A flip back to
  // false inside the same mount means the user signed out from a page below
  // this route, so the sign-in redirect below carries no return state: the
  // next sign-in lands on Home instead of the page they left. A visitor who
  // was never authenticated in this mount (deep link, session-expiry reload)
  // still carries the state and returns to the page they asked for.
  const [sawAuthenticated, setSawAuthenticated] = useState(isAuthenticated);
  if (isAuthenticated && !sawAuthenticated) {
    setSawAuthenticated(true);
  }

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <div className="flex flex-col items-center gap-3">
          <div className="h-8 w-8 rounded-sm bg-primary animate-pulse" />
          <span className="font-sans font-semibold text-text text-base tracking-tight">Owlgarth Finances</span>
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    // The requested location rides in router state (not a ?next= param):
    // state is not bookmarkable or shareable, so no open-redirect surface.
    // A sign-out render carries none - the sign-out navigation already aimed
    // at /login and this redirect replaces the same history entry afterwards,
    // so a from-state here would win the entry and pull the next sign-in
    // back to the page the user deliberately left.
    return (
      <Navigate
        to="/login"
        replace
        state={sawAuthenticated ? undefined : { from: location }}
      />
    );
  }

  return <>{children}</>;
}
