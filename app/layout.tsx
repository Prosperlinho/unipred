import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { AppShell } from "@/components/AppShell";
import "./globals.css";

// Self-hosted (same Inter / Playfair Display files next/font/google would fetch),
// so dev and build never need to reach Google Fonts.
const inter = localFont({
  src: "./fonts/inter-latin-variable.woff2",
  weight: "100 900",
  display: "swap",
  variable: "--font-inter",
});

const playfair = localFont({
  src: [
    { path: "./fonts/playfair-display-latin-variable.woff2", weight: "400 900", style: "normal" },
    { path: "./fonts/playfair-display-latin-italic-variable.woff2", weight: "400 900", style: "italic" },
  ],
  display: "swap",
  variable: "--font-playfair",
});

const siteUrl = process.env.VERCEL_PROJECT_PRODUCTION_URL
  ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
  : "http://localhost:3000";

export const metadata: Metadata = {
  // Needed so share previews (Open Graph images) use absolute links.
  metadataBase: new URL(siteUrl),
  title: "UniPred · Campus Prediction Markets",
  description: "Trade on campus politics, academics, sports and lifestyle using Campus Points.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#08170f",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${inter.variable} ${playfair.variable}`}>
      <body className="font-sans">
        <AppShell>{children}</AppShell>
      </body>
    </html>
  );
}
