import { Component, useCallback, useEffect, useState, type ReactNode } from 'react';
import { resolveAuthScope } from '../shared/authScope.ts';
import { ScopedAuthProvider } from './lib/scopedAuth.tsx';
import { AdminDashboard } from './pages/AdminDashboard.tsx';
import { CheckInPassPage } from './pages/CheckInPassPage.tsx';
import { DirectoryHome } from './pages/DirectoryHome.tsx';
import { MyBookingsPage } from './pages/MyBookingsPage.tsx';
import { ProUpgradePage } from './pages/ProUpgradePage.tsx';
import { AiDocsPage, PrivacyPolicyPage, TermsPage } from './pages/PublicInfoPages.tsx';
import { AdminLoginPage, SignupPage } from './pages/SignupAndLogin.tsx';
import { StorefrontPage } from './pages/StorefrontPage.tsx';
import { SuperadminDashboard } from './pages/SuperadminDashboard.tsx';
import { TeamInvitePage } from './pages/TeamInvitePage.tsx';

class AppErrorBoundary extends Component<
  { children: ReactNode },
  { errorMessage: string }
> {
  state = { errorMessage: '' };

  static getDerivedStateFromError(error: unknown) {
    return {
      errorMessage: error instanceof Error ? error.message : 'Unexpected render error.',
    };
  }

  render() {
    if (this.state.errorMessage) {
      return (
        <main className="grid min-h-screen place-items-center bg-paper p-6 text-ink">
          <div className="w-full max-w-md space-y-3 rounded-2xl border border-stone-200 bg-white p-6 text-center shadow-sm">
            <h1 className="font-display text-2xl font-medium">Something went wrong</h1>
            <p className="text-xs text-stone-600">{this.state.errorMessage}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="primary-button bg-ink text-xs"
            >
              Reload Page
            </button>
          </div>
        </main>
      );
    }
    return this.props.children;
  }
}

export function App() {
  const [pathname, setPathname] = useState(() => window.location.pathname || '/');

  useEffect(() => {
    const onPop = () => setPathname(window.location.pathname || '/');
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const navigate = useCallback((to: string) => {
    window.history.pushState({}, '', to);
    setPathname(new URL(to, window.location.origin).pathname);
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, []);

  const clean = pathname.replace(/\/+$/, '') || '/';
  const authScope = resolveAuthScope(clean);

  const routeView = (() => {
    if (clean === '/') return <DirectoryHome navigate={navigate} />;
    if (clean === '/my-bookings') return <MyBookingsPage navigate={navigate} />;
    if (clean === '/privacy') return <PrivacyPolicyPage navigate={navigate} />;
    if (clean === '/terms') return <TermsPage navigate={navigate} />;
    if (clean === '/docs' || clean === '/docs/ai') return <AiDocsPage navigate={navigate} />;
    if (clean === '/signup') return <SignupPage navigate={navigate} />;
    if (clean === '/admin/login' || clean === '/login') return <AdminLoginPage navigate={navigate} />;
    if (clean === '/admin/upgrade') return <ProUpgradePage navigate={navigate} />;
    if (clean === '/admin') return <AdminDashboard navigate={navigate} />;
    if (clean === '/superadmin') return <SuperadminDashboard navigate={navigate} />;
    if (clean.startsWith('/check-in/')) {
      const token = decodeURIComponent(clean.slice('/check-in/'.length));
      return <CheckInPassPage token={token} navigate={navigate} />;
    }
    if (clean.startsWith('/join/')) {
      const token = decodeURIComponent(clean.slice('/join/'.length));
      return <TeamInvitePage token={token} navigate={navigate} />;
    }

    if (clean.startsWith('/s/')) {
      const parts = clean.slice('/s/'.length).split('/').filter(Boolean);
      const subSlug = decodeURIComponent(parts[0] || '');
      const serviceId = parts[1] === 'service' && parts[2] ? decodeURIComponent(parts[2]) : undefined;
      return <StorefrontPage slug={subSlug} serviceId={serviceId} navigate={navigate} />;
    }

    const parts = clean.slice(1).split('/').filter(Boolean);
    const slug = decodeURIComponent(parts[0] || '');
    const serviceId = parts[1] === 'service' && parts[2] ? decodeURIComponent(parts[2]) : undefined;
    return <StorefrontPage slug={slug} serviceId={serviceId} navigate={navigate} />;
  })();

  return (
    <ScopedAuthProvider scope={authScope}>
      <AppErrorBoundary>{routeView}</AppErrorBoundary>
    </ScopedAuthProvider>
  );
}
