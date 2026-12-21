import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Regency',
  description: 'An MCP control layer for Windows PCs, with approval on the device.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
