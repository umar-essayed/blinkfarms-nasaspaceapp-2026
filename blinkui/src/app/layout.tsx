import type { Metadata, Viewport } from 'next';
import './globals.css';

/* Zoom stays allowed: no maximumScale / userScalable restrictions. */
export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#1F5C36',
};

export const metadata: Metadata = {
  title: 'BlinkFarms — بيانات الحقل بمصدرها',
  description:
    'أداة دعم قرار زراعي تعرض بيانات الحقل مع مصدرها وحالتها وتاريخ رصدها، وتقول «غير متاح» بدل اختراع أرقام.',
  manifest: '/manifest.json',
  appleWebApp: {
    capable: true,
    statusBarStyle: 'default',
    title: 'BlinkFarms',
  },
  icons: {
    icon: [
      { url: '/logo.svg', type: 'image/svg+xml' },
      { url: '/icon-192.png', sizes: '192x192', type: 'image/png' },
      { url: '/icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
    apple: '/apple-touch-icon.png',
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ar" dir="rtl" className="w-full overflow-x-hidden">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link
          rel="preconnect"
          href="https://fonts.gstatic.com"
          crossOrigin="anonymous"
        />
        <link
          href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;500;600;700&display=swap"
          rel="stylesheet"
        />
      </head>
      <body className="antialiased min-h-screen w-full max-w-full overflow-x-hidden font-sans bg-bg text-text">
        {children}
        <script
          dangerouslySetInnerHTML={{
            __html: `
              if ('serviceWorker' in navigator) {
                window.addEventListener('load', function() {
                  navigator.serviceWorker.register('/sw.js').catch(function(err) {});
                });
              }
            `,
          }}
        />
      </body>
    </html>
  );
}
