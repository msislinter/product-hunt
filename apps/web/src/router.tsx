import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
} from '@tanstack/react-router';
import { Layout } from './components/Layout';
import { HomePage } from './routes/HomePage';
import { HuntDetailPage } from './routes/HuntDetailPage';
import { NewHuntPage } from './routes/NewHuntPage';
import { SourcesPage } from './routes/SourcesPage';

const rootRoute = createRootRoute({
  component: () => (
    <Layout>
      <Outlet />
    </Layout>
  ),
});

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  component: HomePage,
});

const newHuntRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/hunts/new',
  validateSearch: (
    search: Record<string, unknown>,
  ): {
    prompt?: string;
    msrp?: number;
    goal?: string;
    depth?: string;
  } => ({
    prompt: typeof search.prompt === 'string' ? search.prompt : undefined,
    msrp:
      typeof search.msrp === 'number'
        ? search.msrp
        : typeof search.msrp === 'string' && search.msrp
          ? Number(search.msrp)
          : undefined,
    goal: typeof search.goal === 'string' ? search.goal : undefined,
    depth: typeof search.depth === 'string' ? search.depth : undefined,
  }),
  component: NewHuntPage,
});

const huntDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/hunts/$id',
  component: HuntDetailPage,
});

const sourcesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/sources',
  component: SourcesPage,
});

const routeTree = rootRoute.addChildren([
  indexRoute,
  newHuntRoute,
  huntDetailRoute,
  sourcesRoute,
]);

export const router = createRouter({
  routeTree,
  defaultPreload: 'intent',
});

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
