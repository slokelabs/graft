import { createBrowserRouter, Navigate } from 'react-router'
import { AuditPage } from './pages/audit'
import { AuthLayout, LoginPage, SetupPage } from './pages/auth'
import { CertificateDetailPage, CertificatesPage, NewCertificatePage } from './pages/certificates'
import { ConsoleLayout } from './pages/console-layout'
import { ConsoleError, ConsoleNotFound, RootError, RootNotFound } from './pages/errors'
import { HostDetailPage, HostsPage, NewHostPage, TokensPage } from './pages/hosts'
import { OverviewPage } from './pages/overview'
import { DnsPage, IssuersPage } from './pages/providers'
import {
  AccessSettingsPage,
  GeneralSettingsPage,
  NotificationSettingsPage,
  RenewalSettingsPage,
  SettingsLayout,
  SystemSettingsPage,
} from './pages/settings'

export const router = createBrowserRouter([
  {
    errorElement: <RootError />,
    children: [
      {
        element: <AuthLayout />,
        children: [
          { path: 'login', element: <LoginPage /> },
          { path: 'setup', element: <SetupPage /> },
        ],
      },
      {
        element: <ConsoleLayout />,
        children: [
          {
            // Keeps the shell on screen when a page throws.
            errorElement: <ConsoleError />,
            children: [
              { index: true, element: <OverviewPage /> },
              { path: 'certificates', element: <CertificatesPage /> },
              { path: 'certificates/new', element: <NewCertificatePage /> },
              { path: 'certificates/:certId', element: <CertificateDetailPage /> },
              { path: 'hosts', element: <HostsPage /> },
              { path: 'hosts/new', element: <NewHostPage /> },
              { path: 'hosts/tokens', element: <TokensPage /> },
              { path: 'hosts/:hostId', element: <HostDetailPage /> },
              { path: 'providers', element: <Navigate to="/providers/issuers" replace /> },
              { path: 'providers/issuers', element: <IssuersPage /> },
              { path: 'providers/dns', element: <DnsPage /> },
              { path: 'audit', element: <AuditPage /> },
              {
                path: 'settings',
                element: <SettingsLayout />,
                children: [
                  { index: true, element: <Navigate to="/settings/general" replace /> },
                  { path: 'general', element: <GeneralSettingsPage /> },
                  { path: 'renewal', element: <RenewalSettingsPage /> },
                  { path: 'access', element: <AccessSettingsPage /> },
                  { path: 'notifications', element: <NotificationSettingsPage /> },
                  { path: 'system', element: <SystemSettingsPage /> },
                ],
              },
              { path: '*', element: <ConsoleNotFound /> },
            ],
          },
        ],
      },
      { path: '*', element: <RootNotFound /> },
    ],
  },
])
