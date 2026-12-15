import type { Metadata, Viewport } from 'next';
import { Cairo } from 'next/font/google';
import './globals.css';
import ConnectionBanner from '@/components/ConnectionBanner';

/* One font for the whole product: Cairo 400..900, Omar's original
   weights from d8cfd16 (Arabic + Latin). */
const cairo = Cairo({
  subsets: ['arabic', 'latin'],
  weight: ['400', '500', '600', '700', '800', '900'],
  variable: '--font-cairo',
  display: 'swap',
});

/* Zoom stays allowed: no maximumScale / userScalable restrictions. */
export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#384536',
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
    icon: [{ url: '/logo.png', type: 'image/png', sizes: '512x512' }],
    apple: '/logo.png',
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="ar"
      dir="rtl"
      className={`${cairo.variable} scroll-smooth w-full overflow-x-hidden bg-[#F8F5EE]`}
    >
      {/* Map tiles load same-origin through /api/tiles (allowlisted proxy),
          so no third-party tile host needs a preconnect. */}
      <body className="antialiased min-h-screen w-full max-w-full overflow-x-hidden font-sans bg-[#F8F5EE] text-[#243023]">
        <ConnectionBanner />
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
