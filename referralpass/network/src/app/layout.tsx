export const metadata = { title: "ReferralPass Network" };

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body style={{ font: "15px/1.5 system-ui", maxWidth: 1100, margin: "2rem auto", padding: "0 1rem" }}>{children}</body>
    </html>
  );
}
