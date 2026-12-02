import { useEffect, useState } from 'react';
import { ConsoleApp } from './components/ConsoleApp';
import { LandingSite } from './components/LandingSite';

function shouldOpenConsoleInitially(): boolean {
  if (typeof window === 'undefined') return false;
  const params = new URLSearchParams(window.location.search);
  return (
    window.location.pathname.startsWith('/console') ||
    params.get('view') === 'console' ||
    params.get('autostart') === '1'
  );
}

export default function App() {
  const [view, setView] = useState<'site' | 'console'>(() =>
    shouldOpenConsoleInitially() ? 'console' : 'site'
  );

  useEffect(() => {
    const onPopState = () => {
      setView(shouldOpenConsoleInitially() ? 'console' : 'site');
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigateTo = (next: 'site' | 'console') => {
    setView(next);
    const targetUrl = next === 'console' ? '/console' : '/';
    window.history.pushState({}, '', targetUrl);
    window.scrollTo({ top: 0, behavior: 'auto' });
  };

  if (view === 'console') {
    return <ConsoleApp onBackToSite={() => navigateTo('site')} />;
  }

  return <LandingSite onOpenConsole={() => navigateTo('console')} />;
}
