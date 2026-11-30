import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Ozzy — AI workspace",
  description: "A streaming chat interface for Ozzy, your AI assistant.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" data-theme="dark">
      <body>{children}</body>
    </html>
  );
}
