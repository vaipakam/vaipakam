import { useTranslation } from 'react-i18next';
import { Quote } from 'lucide-react';
import './ProjectStatement.css';

/**
 * The one fixed statement every "For projects" page carries (#3884,
 * ProjectKitDesign section 3): a project may quote it in full. It lives in
 * this one component, with one translation key, so no page can carry a
 * reworded copy. The English text is the design's, word for word.
 */
export function ProjectStatement() {
  const { t } = useTranslation();
  return (
    <aside className="project-statement" aria-label={t('forProjects.statementLabel')}>
      <Quote size={20} aria-hidden="true" className="project-statement-icon" />
      <p data-claim="open-to-any-token">{t('forProjects.statement')}</p>
    </aside>
  );
}
