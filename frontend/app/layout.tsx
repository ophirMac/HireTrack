import type { Metadata, Viewport } from 'next';
import '@fontsource-variable/bricolage-grotesque';
import '@fontsource-variable/instrument-sans';
import './globals.css';
import Sidebar from '@/components/Sidebar';
import { ToastProvider } from '@/components/ui/Toast';
import SwRegister from '@/components/SwRegister';

export const metadata: Metadata = {
  title: 'HireTrack',
  description: 'Job application tracking — powered by your Gmail inbox',
  // Shown in mobile browser chrome and PWA titlebar
  applicationName: 'HireTrack',
  appleWebApp: {
    capable: true,
    statusBarStyle: 'black-translucent',
    title: 'HireTrack',
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: '#11131a',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className="dark">
      <body className="flex h-dvh overflow-hidden bg-surface font-sans">
        <SwRegister />
        <ToastProvider>
          <Sidebar />
          {/* Bottom padding clears the mobile tab bar */}
          <main className="flex-1 overflow-y-auto min-w-0 pt-[env(safe-area-inset-top)] pb-[calc(4.5rem+env(safe-area-inset-bottom))] md:pb-0">
            {children}
          </main>
        </ToastProvider>
      </body>
    </html>
  );
}
