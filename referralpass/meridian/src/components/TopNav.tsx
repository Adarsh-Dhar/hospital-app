"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

interface Me {
  username: string;
  role: string;
}

export default function TopNav() {
  const [me, setMe] = useState<Me | null>(null);
  const [dark, setDark] = useState(false);
  const router = useRouter();

  useEffect(() => {
    const t = setTimeout(() => setDark(document.documentElement.classList.contains("dark")), 0);
    fetch("/api/me")
      .then(r => (r.ok ? r.json() : null))
      .then(j => setMe(j?.user ?? null))
      .catch(() => {});
    return () => clearTimeout(t);
  }, []);

  function toggleTheme() {
    const next = !dark;
    setDark(next);
    document.documentElement.classList.toggle("dark", next);
    try {
      localStorage.setItem("theme", next ? "dark" : "light");
    } catch {}
  }

  async function logout() {
    await fetch("/api/logout", { method: "POST" });
    setMe(null);
    router.push("/login");
  }

  return (
    <header className="border-b border-slate-200 bg-white">
      <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-3">
        <div>
          <span className="text-lg font-bold">Meridian Regional Specialist</span>
          <span className="ml-2 rounded bg-slate-100 px-2 py-0.5 text-xs text-slate-600">receiver</span>
        </div>
        <div className="flex items-center gap-3 text-sm text-slate-600">
          <button
            onClick={toggleTheme}
            aria-label={dark ? "Switch to light mode" : "Switch to dark mode"}
            className="rounded-lg border border-slate-300 p-1.5 text-slate-600 hover:bg-slate-100"
          >
            {dark ? (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <circle cx="12" cy="12" r="4" />
                <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
              </svg>
            ) : (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />
              </svg>
            )}
          </button>
          {me ? (
            <>
              <span>
                {me.username} <span className="text-slate-400">({me.role})</span>
              </span>
              <button onClick={logout} className="text-slate-500 hover:text-slate-900 underline">
                sign out
              </button>
            </>
          ) : (
            <a href="/login" className="text-slate-700 underline">
              sign in
            </a>
          )}
        </div>
      </div>
    </header>
  );
}
