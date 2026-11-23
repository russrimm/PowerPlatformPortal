"use client";
import { SessionProvider, useSession } from "next-auth/react";
import { createContext, useContext, useState } from "react";
import SessionMonitor from "./components/SessionMonitor";

const SessionExpiredContext = createContext(false);

export function useSessionExpired() {
  return useContext(SessionExpiredContext);
}

function SessionState({ children }: { children: React.ReactNode }) {
  const { data: session, status } = useSession();
  const [hadSession, setHadSession] = useState(false);
  if (status === 'authenticated' && !session?.error && !hadSession) {
    setHadSession(true);
  }

  // ClientLayout remounts the home page when switching to its signed-out shell.
  // Keep session history above that boundary so the expiry message survives.
  return (
    <SessionExpiredContext.Provider value={hadSession && status === 'unauthenticated'}>
      <SessionMonitor />
      {children}
    </SessionExpiredContext.Provider>
  );
}

export default function SessionProviderWrapper({ children }: { children: React.ReactNode }) {
  return (
    <SessionProvider 
      refetchInterval={2 * 60} // Refetch session every 2 minutes to detect token expiration faster
      refetchOnWindowFocus={true}
    >
      <SessionState>{children}</SessionState>
    </SessionProvider>
  );
}