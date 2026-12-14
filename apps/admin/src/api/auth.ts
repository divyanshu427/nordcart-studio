import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { http } from './client';

export interface CurrentUser {
  email: string;
  role: 'admin' | 'editor';
}

const ME = ['auth', 'me'] as const;

/** Who is logged in. Errors with status 401 when nobody is. */
export function useCurrentUser() {
  return useQuery<CurrentUser>({
    queryKey: ME,
    queryFn: () => http('/auth/me', { redirectOn401: false }),
    retry: false,
    staleTime: Infinity, // changes only on login/logout, which update it directly
  });
}

export function useLogin() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (credentials: { email: string; password: string }) =>
      http<CurrentUser>('/auth/login', { method: 'POST', body: JSON.stringify(credentials), redirectOn401: false }),
    onSuccess: (user) => qc.setQueryData(ME, user),
  });
}

export function useLogout() {
  return useMutation({
    mutationFn: () => http('/auth/logout', { method: 'POST', redirectOn401: false }),
    // A full page load: drops every cached campaign along with the session.
    onSettled: () => window.location.assign('/login'),
  });
}
