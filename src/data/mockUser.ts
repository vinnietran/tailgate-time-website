import { User } from "firebase/auth";

export const mockUser = {
  uid: "dev-host-001",
  displayName: "Jordan Tailgater",
  email: "jordan@tailgatetime.com",
  photoURL: null,
  providerData: [
    {
      providerId: "password",
      uid: "jordan@tailgatetime.com",
      displayName: "Jordan Tailgater",
      email: "jordan@tailgatetime.com",
      phoneNumber: null,
      photoURL: null
    }
  ]
} as User;

export const localPreview = import.meta.env.DEV && import.meta.env.VITE_E2E_MOCK_FIREBASE === "true";

// Switch between fixtures in this tab only. Firebase Auth remains disconnected.
export function switchPreview(guest: boolean) {
  if (!localPreview) return;
  if (guest) window.sessionStorage.setItem("tt.mock.guest", "1");
  else window.sessionStorage.removeItem("tt.mock.guest");
  window.location.replace(guest ? "/login" : "/dashboard");
}
