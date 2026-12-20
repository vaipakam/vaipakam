import { Suspense } from 'react';
import { Route, Routes } from 'react-router-dom';
import { Shell } from './app/Shell';
import { useCopy } from './shared/copy/useCopy';
import { OrientationCard } from './shared/help/OrientationCard';
import { NotBuilt, NotFound } from './routes/NotBuilt';
import { BUILT_PAGES } from './routes/builtPages';
import { PAGES } from './routes/pageMap';

/**
 * Every route of the page map exists from day one (rulebook §4). A page
 * renders its honest placeholder until its PR replaces the element here;
 * nothing else about the route changes, so bookmarks and the guide's deep
 * links are stable from the first deploy. A built Advanced page carries
 * the orientation card a Basic reader sees on top of it (ACC-07).
 */
export function App() {
  const { format } = useCopy();
  return (
    <Routes>
      <Route element={<Shell />}>
        {PAGES.map((page) => {
          const Page = BUILT_PAGES[page.path];
          return (
            <Route
              key={page.path}
              path={page.path}
              element={
                Page ? (
                  <>
                    <OrientationCard page={page} />
                    <Suspense
                      key={page.path}
                      fallback={
                        <p className="route-loading tier-b" data-testid="route-loading" role="status">
                          {format('shell.openingPage', { page: page.name })}
                        </p>
                      }
                    >
                      <Page />
                    </Suspense>
                  </>
                ) : (
                  <NotBuilt page={page} />
                )
              }
            />
          );
        })}
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}
