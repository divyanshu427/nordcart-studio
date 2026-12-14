import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useCurrentUser } from '../../api/auth';

/**
 * Wraps every page except /login. Asks the API "who am I?" once; not logged
 * in → login page, with a way back here afterwards.
 *
 * This is for the USER'S convenience only. The real protection is on the
 * server: every /admin request is checked there, whatever the browser does.
 */
export function RequireAuth() {
  const me = useCurrentUser();
  const location = useLocation();

  if (me.isPending) {
    return <div className="py-24 text-center text-sm text-gray-500">Loading…</div>;
  }
  if (me.isError) {
    const next = encodeURIComponent(location.pathname + location.search);
    return <Navigate to={`/login?next=${next}`} replace />;
  }
  return <Outlet />;
}
