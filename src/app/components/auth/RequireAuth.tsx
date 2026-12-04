import type { ReactNode } from "react";
import { Navigate, useLocation } from "react-router";

import { useUserAccess } from "../../context/UserAccessContext";

interface RequireAuthProps {
  children: ReactNode;
}

export function RequireAuth({ children }: RequireAuthProps) {
  const { isAuthenticated, isAuthLoading } = useUserAccess();
  const location = useLocation();

  if (isAuthLoading) {
    return (
      <div
        className="flex min-h-screen items-center justify-center bg-neutral-950 p-6 text-white"
        role="status"
      >
        Loading your account…
      </div>
    );
  }

  if (!isAuthenticated) {
    return (
      <Navigate
        to="/login"
        replace
        state={{
          from: `${location.pathname}${location.search}`,
        }}
      />
    );
  }

  return <>{children}</>;
}