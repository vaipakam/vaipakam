import { lazy, type ComponentType } from 'react';
import { ActivityPage } from '../pages/activity/ActivityPage';
import { AlertsPage } from '../pages/alerts/AlertsPage';
import { BorrowPage } from '../pages/borrow/BorrowPage';
import { ClaimsPage } from '../pages/claims/ClaimsPage';
import { DeskPage } from '../pages/desk/DeskPage';
import { HomePage } from '../pages/home/HomePage';
import { KitPage } from '../pages/kit/KitPage';
import { LendPage } from '../pages/lend/LendPage';
import { OfferPage } from '../pages/offers/OfferPage';
import { OffersPage } from '../pages/offers/OffersPage';
import { PrivatePage } from '../pages/private/PrivatePage';
import { PositionPage } from '../pages/position/PositionPage';
import { PositionsPage } from '../pages/positions/PositionsPage';
import { ProtectionPage } from '../pages/protection/ProtectionPage';
import { CheckupPage } from '../pages/checkup/CheckupPage';
import { RecoverPage } from '../pages/recover/RecoverPage';
import { RentPage } from '../pages/rent/RentPage';
import { RewardsPage } from '../pages/rewards/RewardsPage';
import { RisksPage } from '../pages/risks/RisksPage';
import { WalletKeysPage } from '../pages/walletKeys/WalletKeysPage';
import { SettingsPage } from '../pages/settings/SettingsPage';
import { VaultPage } from '../pages/vault/VaultPage';

/** The governance page decodes calls against the Diamond's whole ABI, which
 *  no other page needs, so it loads with the route instead of with the app. */
const GovernancePage = lazy(() => import('../pages/governance/GovernancePage').then((m) => ({ default: m.GovernancePage })));
/** The Console reads the price guard's ABI and the settings readers, which
 *  no other page needs, so it loads with the route too. */
const ConsolePage = lazy(() => import('../pages/console/ConsolePage').then((m) => ({ default: m.ConsolePage })));
/** Analytics is a public page most sessions never open, so it loads with
 *  the route too. */
const AnalyticsPage = lazy(() => import('../pages/analytics/AnalyticsPage').then((m) => ({ default: m.AnalyticsPage })));
/** Observed rates is a public page reached from Analytics; it loads with the route. */
const RatesPage = lazy(() => import('../pages/rates/RatesPage').then((m) => ({ default: m.RatesPage })));

/** The page each BUILT route renders, by page-map path. A route not listed
 *  keeps its honest placeholder; `pageMap.test.ts` holds this map and the
 *  page map's `built` flags to one another. */
export const BUILT_PAGES: Readonly<Record<string, ComponentType>> = {
  '/': HomePage,
  '/borrow': BorrowPage,
  '/lend': LendPage,
  '/positions': PositionsPage,
  '/governance': GovernancePage,
  '/positions/:id': PositionPage,
  '/claims': ClaimsPage,
  '/vault': VaultPage,
  '/offers': OffersPage,
  '/offers/:id': OfferPage,
  '/alerts': AlertsPage,
  '/activity': ActivityPage,
  '/settings': SettingsPage,
  '/rent': RentPage,
  '/rewards': RewardsPage,
  '/protection': ProtectionPage,
  '/desk': DeskPage,
  '/console': ConsolePage,
  '/recover': RecoverPage,
  '/analytics': AnalyticsPage,
  '/risks': RisksPage,
  '/wallet-keys': WalletKeysPage,
  '/rates': RatesPage,
  '/kit': KitPage,
  '/private': PrivatePage,
  '/checkup': CheckupPage,
};
