import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { MutationCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App } from './App.tsx';
import { ApiError } from './lib/api.ts';
import { showToast } from './lib/toastStore.ts';
import './styles.css';

const queryClient = new QueryClient({
  mutationCache: new MutationCache({
    onError: (error) => {
      if (error instanceof ApiError) {
        if (error.requiresAccessAuth) return;
        showToast(error.message, { tone: 'error' });
        return;
      }
      if (error instanceof Error && error.message) {
        showToast(error.message, { tone: 'error' });
        return;
      }
      showToast('Something went wrong. Please try again.', { tone: 'error' });
    },
  }),
  defaultOptions: {
    queries: {
      // A food's macros don't change while you're looking at them, and phone
      // connections are worth being frugal with.
      staleTime: 60_000,
      retry: 1,
      // Installed on a phone the app is resumed far more often than it is
      // loaded, and a resume is exactly when the data is most likely to have
      // moved on -- food logged from a chat, or on another device. staleTime
      // still applies, so flicking between apps costs nothing; coming back
      // after a minute or more refetches.
      refetchOnWindowFocus: true,
    },
  },
});

// The iPhone app logged something outside these screens (widget, Watch, scale).
window.addEventListener('bodytracker:changed', () => void queryClient.invalidateQueries());

const root = document.getElementById('root');
if (!root) throw new Error('#root missing from index.html');

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);
