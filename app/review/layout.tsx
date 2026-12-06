import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Customer Experience Review | Marine Creatures',
  description: 'Private customer review submission portal for Marine Creatures verified patrons.',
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

export default function ReviewLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <>{children}</>;
}
