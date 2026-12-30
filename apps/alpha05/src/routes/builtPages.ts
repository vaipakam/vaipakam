import { lazy, type ComponentType } from 'react';
import { HomePage } from '../pages/home/HomePage';

/**
 * Every page but Home loads with its route (#4443). A page's code, and the
 * contract ABIs only it reads, then arrive when the page is opened, so the
 * first screen downloads Home and the app shell alone. Home stays in the
 * entry so the first screen never waits on a second request.
 *
 * Governance decodes calls against the Diamond's whole ABI, the Console reads
 * the price guard's ABI, and Analytics and Rates are public pages most
 * sessions never open: those four were the first pages loaded this way.
 */
function page<K extends string>(
  load: () => Promise<Record<K, ComponentType>>,
  name: K,
): ComponentType {
  return lazy(() => load().then((m): { default: ComponentType } => ({ default: m[name] })));
}

const ActivityPage = page(() => import('../pages/activity/ActivityPage'), 'ActivityPage');
const AlertsPage = page(() => import('../pages/alerts/AlertsPage'), 'AlertsPage');
const BorrowPage = page(() => import('../pages/borrow/BorrowPage'), 'BorrowPage');
const ClaimsPage = page(() => import('../pages/claims/ClaimsPage'), 'ClaimsPage');
const DeskPage = page(() => import('../pages/desk/DeskPage'), 'DeskPage');
const KitPage = page(() => import('../pages/kit/KitPage'), 'KitPage');
const LendPage = page(() => import('../pages/lend/LendPage'), 'LendPage');
const LendNowPage = page(() => import('../pages/lend/LendNowPage'), 'LendNowPage');
const OfferPage = page(() => import('../pages/offers/OfferPage'), 'OfferPage');
const OffersPage = page(() => import('../pages/offers/OffersPage'), 'OffersPage');
const PrivatePage = page(() => import('../pages/private/PrivatePage'), 'PrivatePage');
const MovePage = page(() => import('../pages/move/MovePage'), 'MovePage');
const SetupLendingPage = page(() => import('../pages/lend/SetupLendingPage'), 'SetupLendingPage');
const ListPage = page(() => import('../pages/list/ListPage'), 'ListPage');
const PositionPage = page(() => import('../pages/position/PositionPage'), 'PositionPage');
const PositionsPage = page(() => import('../pages/positions/PositionsPage'), 'PositionsPage');
const ProtectionPage = page(() => import('../pages/protection/ProtectionPage'), 'ProtectionPage');
const CheckupPage = page(() => import('../pages/checkup/CheckupPage'), 'CheckupPage');
const RecoverPage = page(() => import('../pages/recover/RecoverPage'), 'RecoverPage');
const RentPage = page(() => import('../pages/rent/RentPage'), 'RentPage');
const RewardsPage = page(() => import('../pages/rewards/RewardsPage'), 'RewardsPage');
const RisksPage = page(() => import('../pages/risks/RisksPage'), 'RisksPage');
const WalletKeysPage = page(() => import('../pages/walletKeys/WalletKeysPage'), 'WalletKeysPage');
const SettingsPage = page(() => import('../pages/settings/SettingsPage'), 'SettingsPage');
const VaultPage = page(() => import('../pages/vault/VaultPage'), 'VaultPage');
const GovernancePage = page(() => import('../pages/governance/GovernancePage'), 'GovernancePage');
const ConsolePage = page(() => import('../pages/console/ConsolePage'), 'ConsolePage');
const AnalyticsPage = page(() => import('../pages/analytics/AnalyticsPage'), 'AnalyticsPage');
const RatesPage = page(() => import('../pages/rates/RatesPage'), 'RatesPage');

/** The page each BUILT route renders, by page-map path. A route not listed
 *  keeps its honest placeholder; `pageMap.test.ts` holds this map and the
 *  page map's `built` flags to one another. */
export const BUILT_PAGES: Readonly<Record<string, ComponentType>> = {
  '/': HomePage,
  '/markets': page(() => import('../pages/markets/MarketsPage'), 'MarketsPage'),
  '/orders': page(() => import('../pages/markets/OrdersPage'), 'OrdersPage'),
  '/borrow': BorrowPage,
  '/lend': LendPage,
  '/lend/now': LendNowPage,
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
  '/list': ListPage,
  '/move': MovePage,
  '/lend/setup': SetupLendingPage,
  '/checkup': CheckupPage,
};
