import {
  Lock,
  Eye,
  Server,
  FileCheck,
  Users,
  AlertTriangle,
  ShieldAlert,
} from "lucide-react";
import { Trans, useTranslation } from "react-i18next";
import { appUrl } from "../lib/appUrl";
import type { TFunction } from "i18next";
import "./Security.css";

/* The marketing surface (labs.vaipakam.com) is wallet-free and
 * chain-agnostic by design. Each Security card describes a property
 * of the protocol; the per-chain Diamond / facet addresses + live
 * event feed live on the connected-app surface, reachable via the
 * Footer "Smart Contracts" link. That link goes through `appUrl`
 * like every other destination — Analytics is now ported to
 * `apps/app` (#1959), so it follows the cutover rather than being
 * pinned to one deployment. The cards therefore intentionally
 * carry NO inline verify links — the marketing page is the high-
 * level claim, the connected app is where the artifacts are.
 */

interface SecurityCard {
  icon: React.ReactNode;
  title: string;
  description: string;
}

function buildItems(t: TFunction): SecurityCard[] {
  return [
    {
      icon: <Lock size={22} />,
      title: t('security.diamondTitle'),
      description: t('security.diamondDesc'),
    },
    {
      icon: <Server size={22} />,
      title: t('security.vaultTitle'),
      description: t('security.vaultDesc'),
    },
    {
      icon: <Eye size={22} />,
      title: t('security.transparencyTitle'),
      description: t('security.transparencyDesc'),
    },
    {
      icon: <AlertTriangle size={22} />,
      title: t('security.slippageTitle'),
      description: t('security.slippageDesc'),
    },
    {
      icon: <FileCheck size={22} />,
      title: t('security.auditTitle'),
      description: t('security.auditDesc'),
    },
    {
      icon: <Users size={22} />,
      title: t('security.kycTitle'),
      description: t('security.kycDesc'),
    },
  ];
}

export default function Security() {
  const { t } = useTranslation();
  const items = buildItems(t);
  const appHost = new URL(appUrl('home')).host;

  return (
    <section className="section security" id="security">
      <div className="container">
        <div className="security-header">
          <span className="section-label">{t('security.sectionLabel')}</span>
          <h2 className="section-title">{t('security.title')}</h2>
          <p className="section-subtitle">{t('security.subtitle')}</p>
        </div>

        <div className="security-grid">
          {items.map((item) => (
            <div key={item.title} className="security-card">
              <div className="security-icon">{item.icon}</div>
              <h3 className="security-card-title">{item.title}</h3>
              <p className="security-card-desc">{item.description}</p>
            </div>
          ))}
        </div>

        {/* How to check a position (NFT anti-fake work; owner decision
            2026-12-08 for #4310). There is no standalone verifier page: a
            position is checked by opening it in the app, and viewing one
            never needs a wallet connection or a signature. A "verify" page
            that asks for either is not ours. The host shown is read from
            the same app-address helper as the link, so the two cannot
            disagree after a host change. */}
        <aside className="security-verifier-note" aria-label={t('security.positionCheckLabel')}>
          <ShieldAlert size={20} aria-hidden="true" className="security-verifier-note-icon" />
          <p>
            <Trans
              i18nKey="security.positionCheckNote"
              values={{ domain: appHost }}
              components={{
                app: <a href={appUrl('home')} target="_blank" rel="noopener noreferrer" />,
              }}
            />
          </p>
        </aside>
      </div>
    </section>
  );
}
