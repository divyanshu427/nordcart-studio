import { LogOut } from 'lucide-react';
import { useCurrentUser, useLogout } from '../../api/auth';
import { Button } from '../../components/ui/Button';

/** "ana@example.com · admin  [Log out]" */
export function AccountMenu() {
  const { data: user } = useCurrentUser();
  const logout = useLogout();
  if (!user) return null;

  return (
    <div className="flex items-center gap-3 text-sm text-gray-500">
      <span>
        {user.email} · <span className="font-medium text-gray-700">{user.role}</span>
      </span>
      <Button variant="ghost" size="sm" onClick={() => logout.mutate()} disabled={logout.isPending}>
        <LogOut className="h-4 w-4" />
        Log out
      </Button>
    </div>
  );
}
