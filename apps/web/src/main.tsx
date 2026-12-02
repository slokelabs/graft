import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { RouterProvider } from 'react-router'
import { Toaster } from 'sonner'
import { LocaleProvider } from '@/components/providers/intl'
import { RefreshProvider } from '@/components/providers/refresh'
import { TooltipProvider } from '@/components/ui/tooltip'
import { router } from './router'
import '@fontsource/ibm-plex-sans/400.css'
import '@fontsource/ibm-plex-sans/500.css'
import '@fontsource/ibm-plex-sans/600.css'
import '@fontsource/ibm-plex-mono/400.css'
import '@fontsource/ibm-plex-mono/500.css'
import '@fontsource/ibm-plex-mono/600.css'
import './globals.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <LocaleProvider>
      <RefreshProvider>
        <TooltipProvider delayDuration={200}>
          <RouterProvider router={router} />
        </TooltipProvider>
        <Toaster
          position="bottom-right"
          toastOptions={{
            style: {
              background: 'var(--elevated)',
              color: 'var(--fg)',
              border: '1px solid var(--line)',
              borderRadius: '8px',
              boxShadow: 'var(--elevation-md)',
              fontFamily: 'var(--font-sans)',
              fontSize: '0.875rem',
            },
          }}
        />
      </RefreshProvider>
    </LocaleProvider>
  </StrictMode>,
)
