import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { AxiosError } from 'axios';
import toast from 'react-hot-toast';
import { useTranslation } from 'react-i18next';
import { authApi, currenciesApi } from '../../api/client';
import MainCurrencyField from '../currencies/MainCurrencyField';
import { useMainCurrency } from '../../hooks/useMainCurrency';
import { getApiErrorMessage } from '../../utils/errors';

const inputClassName =
  'w-full bg-surface-muted border border-border rounded-none px-3 py-2 font-mono text-sm text-text focus:ring-2 focus:ring-border-focus focus:outline-hidden transition-all';

export default function ResetAccountSection() {
  const { t } = useTranslation('settings');
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  // The name default is a translatable UI seed: it becomes user-editable
  // persisted data the moment the form is submitted.
  const [workspaceName, setWorkspaceName] = useState(() => t('resetAccount.defaultWorkspaceName'));
  // Signed-in source: the authenticated catalog (same key and retry shape
  // as the create-workspace form's query - keep the two in sync), not the
  // current workspace's enabled set: the reset creates a fresh workspace,
  // and its choices must not be limited by the old one. Custom rows ride
  // in the list but cannot be picked - the field drops them itself.
  const { data: catalog = [] } = useQuery({
    queryKey: ['currency-catalog'],
    queryFn: currenciesApi.catalog,
    retry: (failureCount, error) => {
      const status = (error as AxiosError)?.response?.status;
      if (status === 400 || status === 403) return false;
      return failureCount < 1;
    },
  });
  const { value: currencyChoice, change: setCurrencyChoice } = useMainCurrency(catalog);
  const [password, setPassword] = useState('');
  const [confirmShared, setConfirmShared] = useState(false);
  const [isResetting, setIsResetting] = useState(false);

  const handleReset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password) return;
    // Main is seeded at mount and every pick replaces it, so this is a
    // structural guard (matching the workspace form's): the payload below
    // always carries at least one code.
    if (!currencyChoice.main) return;

    setIsResetting(true);
    try {
      const result = await authApi.resetAccount({
        password,
        workspace_name: workspaceName.trim() || t('resetAccount.defaultWorkspaceName'),
        currency_codes: [currencyChoice.main, ...currencyChoice.extras],
        confirm_shared: confirmShared,
      });
      queryClient.clear();
      toast.success(t('resetAccount.success', { name: result.workspace_name }));
      navigate('/');
    } catch (error: unknown) {
      toast.error(getApiErrorMessage(error, t('resetAccount.failed')));
    } finally {
      setIsResetting(false);
      setPassword('');
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h3 className="font-sans font-semibold text-warning-text text-sm mb-1">{t('resetAccount.title')}</h3>
        <p className="text-sm text-text-muted">
          {t('resetAccount.body')}
        </p>
      </div>

      <form onSubmit={handleReset} className="space-y-4">
        <div>
          <label htmlFor="reset-workspace-name" className="block font-mono text-[9px] uppercase tracking-widest text-text-muted mb-1">
            {t('resetAccount.workspaceNameLabel')}
          </label>
          <input
            id="reset-workspace-name"
            value={workspaceName}
            onChange={(e) => setWorkspaceName(e.target.value)}
            maxLength={100}
            className={inputClassName}
          />
        </div>

        <MainCurrencyField
          value={currencyChoice}
          onChange={setCurrencyChoice}
          currencies={catalog}
        />

        <label className="flex items-start gap-2 text-sm text-text-muted cursor-pointer">
          <input
            type="checkbox"
            checked={confirmShared}
            onChange={(e) => setConfirmShared(e.target.checked)}
            className="mt-0.5"
          />
          <span>{t('resetAccount.confirmShared')}</span>
        </label>

        <div>
          <label htmlFor="reset-password" className="block font-mono text-[9px] uppercase tracking-widest text-text-muted mb-1">
            {t('resetAccount.passwordLabel')}
          </label>
          <input
            id="reset-password"
            type="password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className={inputClassName}
            placeholder={t('resetAccount.passwordPlaceholder')}
          />
        </div>

        <button
          type="submit"
          disabled={isResetting || !password}
          className="bg-surface border border-warning/40 text-warning-text px-3 py-1.5 rounded-sm text-xs font-medium hover:bg-warning-bg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {isResetting ? t('resetAccount.submitting') : t('resetAccount.submit')}
        </button>
      </form>
    </div>
  );
}
