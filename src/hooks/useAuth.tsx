import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { onAuthStateChanged, User } from "firebase/auth";
import { doc, getDoc } from "firebase/firestore";
import { auth, db } from "../lib/firebase";
import { localPreview, mockUser } from "../data/mockUser";
import { debugAuthLog } from "../utils/debug";

type AuthContextValue = {
  user: User | null;
  loading: boolean;
  isAdmin: boolean;
  adminLoading: boolean;
  refreshAdminClaim: () => Promise<void>;
};

const AuthContext = createContext<AuthContextValue>({
  user: null,
  loading: true,
  isAdmin: false,
  adminLoading: true,
  refreshAdminClaim: async () => {}
});

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [isAdmin, setIsAdmin] = useState(false);
  const [adminLoading, setAdminLoading] = useState(true);

  const loadAdminAccess = useCallback(async (currentUser: User | null) => {
    if (!currentUser || !db) {
      setIsAdmin(false);
      setAdminLoading(false);
      return;
    }

    setAdminLoading(true);
    setIsAdmin(false);
    try {
      const token = await currentUser.getIdTokenResult();
      const admin = token.claims.admin === true ||
        (await getDoc(doc(db, "users", currentUser.uid))).data()?.admin === true;
      if (auth?.currentUser === currentUser) setIsAdmin(admin);
    } catch (error) {
      console.error("Failed to resolve admin access", error);
      if (auth?.currentUser === currentUser) setIsAdmin(false);
    } finally {
      if (auth?.currentUser === currentUser) setAdminLoading(false);
    }
  }, []);

  useEffect(() => {
    debugAuthLog("init", {
      hasAuth: Boolean(auth),
      projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID ? "set" : "missing"
    });

    if (!auth) {
      if (localPreview && window.sessionStorage.getItem("tt.mock.guest") !== "1") {
        setUser(mockUser);
        debugAuthLog("fallback:mock-user", { uid: mockUser.uid });
      }
      setLoading(false);
      setAdminLoading(false);
      return;
    }

    const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
      setLoading(false);
      void loadAdminAccess(currentUser);
      debugAuthLog("state-changed", { signedIn: Boolean(currentUser) });
    });

    return () => unsubscribe();
  }, [loadAdminAccess]);

  const refreshAdminClaim = useCallback(async () => {
    await loadAdminAccess(auth?.currentUser ?? null);
  }, [loadAdminAccess]);

  const value = useMemo(
    () => ({ user, loading, isAdmin, adminLoading, refreshAdminClaim }),
    [adminLoading, isAdmin, loading, refreshAdminClaim, user]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  return useContext(AuthContext);
}
