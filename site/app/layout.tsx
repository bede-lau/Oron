import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Oron — Your personal assistant",
  formatDetection: { telephone: false },
  description:
    "Your private workspace for research, memory and reviewed tasks.",
  icons: { icon: [{ url: "/images/oron-avatar-v1.webp?v=avatar", type: "image/webp" }] },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f6f6f4" },
    { media: "(prefers-color-scheme: dark)", color: "#101011" },
  ],
};

/* Apply saved appearance before first paint to avoid a flash on load. */
const themeScript = `(function(){var r=document.documentElement;try{var t=localStorage.getItem("oron-theme");if(t==="light"||t==="dark")r.setAttribute("data-theme",t);r.classList.toggle("dark",t==="dark"||((!t||t==="system")&&matchMedia("(prefers-color-scheme: dark)").matches));var a=localStorage.getItem("oron-accent");r.setAttribute("data-accent",a==="aurora"||a==="tide"||a==="citrus"||a==="slate"?a:"aurora");}catch(e){r.setAttribute("data-accent","aurora");}})();`;

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <link rel="preload" href="/fonts/Geist.woff2" as="font" type="font/woff2" crossOrigin="anonymous" />
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body className="relative">{children}</body>
    </html>
  );
}
