import { Link } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { useWorkspace } from '../../contexts/WorkspaceContext'
import { secondaryButtonClass } from './formStyles'

interface Props {
  /** The record's list - the link's destination. */
  linkTo: string
  /** Link label, translated by the calling page from its own namespace. */
  linkLabel: string
}

/** A record this workspace does not have (foreign, deleted or garbage id)
 *  says so, with a link to its list - never an empty page with working
 *  fields. Self-translates the sentence and reads the workspace name from
 *  context; call sites pass only the list link, so the wording cannot
 *  drift per surface. */
export default function NotFoundState({ linkTo, linkLabel }: Props) {
  const { t } = useTranslation('common')
  const { workspace } = useWorkspace()

  return (
    <div className="text-center py-12">
      <h3 className="text-sm font-semibold text-text-muted mb-1.5">{t('notFoundWorkspace.message')}</h3>
      {workspace && <p className="text-text-muted mb-6 font-sans">{workspace.name}</p>}
      <Link to={linkTo} className={secondaryButtonClass}>
        {linkLabel}
      </Link>
    </div>
  )
}
