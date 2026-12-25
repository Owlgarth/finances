import { createContext, useContext, type ReactNode } from 'react';
import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query';
import { useLocation, useNavigate } from 'react-router-dom';
import type { AxiosError } from 'axios';
import { useAuth } from './AuthContext';
import { workspacesApi, workspaceMembersApi } from '../api/client';
import { wsKey } from '../api/queryKeys';
import { landingPathAfterSwitch } from '../utils/workspaceLanding';
import type { Workspace, WorkspaceMember, Role } from '../types';

interface WorkspaceContextValue {
  workspace: Workspace | null;
  workspaces: Workspace[];
  currentMembership: WorkspaceMember | null;
  userRole: Role | null;
  isLoading: boolean;
  error: Error | null;
  refetch: () => void;
  switchWorkspace: (id: number) => Promise<void>;
  createWorkspace: (
    name: string,
    currencyCodes?: string[],
    icon?: string | null,
    color?: string | null,
    switchTo?: boolean,
    copyFromWorkspaceId?: number | null,
  ) => Promise<Workspace>;
  deleteWorkspace: (id: number) => Promise<void>;
  updateWorkspace: (data: { name: string; icon?: string | null; color?: string | null }) => Promise<Workspace>;
}

const WorkspaceContext = createContext<WorkspaceContextValue | undefined>(undefined);

// Queries that are NOT workspace-scoped: the signed-in user and the parser
// deployment do not change on a workspace switch, so their caches stay valid.
// `user-preferences` must specifically NOT be removed - it is observed at the
// app root and its fallback would flash the font (UserPreferencesContext).
// Exported: a workspace LEAVE reuses the same keep-set predicate (the
// workspace-scoped cache is equally stale after leaving), and the set must
// have exactly one authored copy.
export const userScopedQueryKeys = new Set(['user-preferences', '2fa-status', 'extraction-config', 'notifications']);

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const { user, isAuthenticated } = useAuth();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();

  const {
    data: workspace,
    isLoading: workspaceLoading,
    error: workspaceError,
    refetch: refetchWorkspace,
  } = useQuery({
    queryKey: ['workspace-current'],
    queryFn: workspacesApi.getCurrent,
    enabled: isAuthenticated,
    retry: (failureCount, error) => {
      const status = (error as AxiosError)?.response?.status
      if (status === 400 || status === 403) return false
      return failureCount < 3
    },
  });

  const {
    data: workspaces = [],
    isLoading: workspacesLoading,
    refetch: refetchWorkspaces,
  } = useQuery({
    queryKey: ['workspaces'],
    queryFn: workspacesApi.list,
    enabled: isAuthenticated,
    retry: (failureCount, error) => {
      const status = (error as AxiosError)?.response?.status
      if (status === 401) return false
      return failureCount < 3
    },
  });

  const {
    data: members,
    isLoading: membersLoading,
    error: membersError,
    refetch: refetchMembers,
  } = useQuery({
    queryKey: wsKey(workspace?.id, ['workspace-members']),
    queryFn: () => workspaceMembersApi.list(workspace!.id),
    enabled: !!workspace?.id,
  });

  const currentMembership = members?.find(m => m.user_id === user?.id) || null;
  const userRole = currentMembership?.role || null;

  const clearWorkspaceScopedQueries = () => {
    // Workspace-scoped queries are keyed with the workspace id
    // (api/queryKeys.ts wsKey), so an entry of the workspace being left can
    // never be served to the workspace being entered - the keys differ at
    // position 0. The purge stays anyway: it drops the left workspace's
    // entries (cache size - they would otherwise sit until gc) and the
    // unprefixed families that are not in the keep set ('workspace-current',
    // 'workspaces', 'currency-catalog', 'public-currencies',
    // 'account-delete-check'), which mounted observers then refetch. Keeping
    // only the user/deployment-scoped families in the keep set is unchanged:
    // forgetting a future *user-scoped* key there costs one extra refetch
    // (safe direction), and the keep-set predicate reads queryKey[0], which
    // is why the keep-set families must never gain a prefix. The purge is a
    // predicate, not a key list: a hardcoded list had already drifted (six
    // dead keys, a dozen missing ones) and re-drifts whenever a query is
    // added.
    queryClient.removeQueries({
      predicate: (query) => !userScopedQueryKeys.has(query.queryKey[0] as string),
    });
  };

  // A create or delete can move the current workspace (the backend picks it
  // server-side), stranding the user on a page about the previous workspace's
  // record; navigate to the same landing a switch uses, so the address always
  // points at a page that exists in the workspace now current. Replace, not
  // push - the address being left belongs to the old workspace. No-op when
  // the current page exists everywhere (the landing equals it).
  const navigateToLanding = () => {
    const current = location.pathname + location.search;
    const landing = landingPathAfterSwitch(location);
    if (landing !== current) navigate(landing, { replace: true });
  };

  const switchMutation = useMutation({
    mutationFn: (workspaceId: number) => workspacesApi.switch(workspaceId),
    onSuccess: () => {
      clearWorkspaceScopedQueries();
      localStorage.removeItem('owlgarth_selected_account');
    },
  });

  const createMutation = useMutation({
    mutationFn: (data: { name: string; currency_codes?: string[]; icon?: string | null; color?: string | null; switch_to?: boolean; copy_from_workspace_id?: number | null }) =>
      workspacesApi.create(data),
    onSuccess: (_created, variables) => {
      // A create that leaves the user in the current workspace (creating does
      // not switch by itself) changes only the workspace list - the scoped
      // cache still describes the workspace now on screen and must survive.
      if (variables.switch_to === false) {
        queryClient.invalidateQueries({ queryKey: ['workspaces'] });
        return;
      }
      clearWorkspaceScopedQueries();
      localStorage.removeItem('owlgarth_selected_account');
      navigateToLanding();
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (workspaceId: number) => workspacesApi.delete(workspaceId),
    onSuccess: () => {
      clearWorkspaceScopedQueries();
      localStorage.removeItem('owlgarth_selected_account');
      navigateToLanding();
    },
  });

  const updateMutation = useMutation({
    mutationFn: (data: { name: string; icon?: string | null; color?: string | null }) => workspacesApi.update(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['workspace-current'] });
      queryClient.invalidateQueries({ queryKey: ['workspaces'] });
    },
  });

  const switchWorkspace = async (id: number) => {
    await switchMutation.mutateAsync(id);
  };

  const createWorkspace = async (
    name: string,
    currencyCodes?: string[],
    icon?: string | null,
    color?: string | null,
    // Default true keeps today's behavior for callers that do not care:
    // only the create form sends false (creating must not switch by itself).
    switchTo: boolean = true,
    copyFromWorkspaceId?: number | null,
  ): Promise<Workspace> => {
    const ws = await createMutation.mutateAsync({ name, currency_codes: currencyCodes, icon, color, switch_to: switchTo, copy_from_workspace_id: copyFromWorkspaceId });
    return ws;
  };

  const deleteWorkspace = async (id: number) => {
    await deleteMutation.mutateAsync(id);
  };

  const updateWorkspace = async (data: { name: string; icon?: string | null; color?: string | null }): Promise<Workspace> => {
    return await updateMutation.mutateAsync(data);
  };

  const refetch = () => {
    refetchWorkspace();
    refetchWorkspaces();
    // refetch() bypasses `enabled` - calling it without a workspace would run
    // the queryFn and dereference `workspace!.id` on null (TypeError).
    if (workspace?.id) {
      refetchMembers();
    }
  };

  const filteredWorkspaceError = (() => {
    if (!workspaceError) return null;
    const status = (workspaceError as AxiosError)?.response?.status;
    if (status === 400 || status === 403) return null;
    return workspaceError;
  })();

  return (
    <WorkspaceContext.Provider
      value={{
        workspace: workspace || null,
        workspaces,
        currentMembership,
        userRole,
        isLoading: workspaceLoading || workspacesLoading || (!!workspace?.id && membersLoading),
        error: (filteredWorkspaceError || membersError) as Error | null,
        refetch,
        switchWorkspace,
        createWorkspace,
        deleteWorkspace,
        updateWorkspace,
      }}
    >
      {children}
    </WorkspaceContext.Provider>
  );
}

export function useWorkspace() {
  const context = useContext(WorkspaceContext);
  if (context === undefined) {
    throw new Error('useWorkspace must be used within a WorkspaceProvider');
  }
  return context;
}
