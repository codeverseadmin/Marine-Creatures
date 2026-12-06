import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Order Settlement & Invoice | Marine Creatures',
  description: 'Cryptographically protected private invoice and order settlement documentation.',
  robots: {
    index: false,
    follow: false,
    nocache: true,
    googleBot: {
      index: false,
      follow: false,
      noimageindex: true,
    },
  },
};

export default function InvoiceLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <>{children}</>;
}
