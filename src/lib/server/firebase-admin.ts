import "server-only";

import { getApps, initializeApp, cert } from "firebase-admin/app";
import { getAuth, type Auth } from "firebase-admin/auth";
import { getFirestore, type Firestore } from "firebase-admin/firestore";

type FirebaseApp = ReturnType<typeof initializeApp>;

let app: FirebaseApp | null = null;
let auth: Auth | null = null;
let db: Firestore | null = null;

function initializeFirebaseAdmin() {
  if (app) return;
  const projectId =
    process.env.FIREBASE_PROJECT_ID ??
    process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID;
  const options = projectId ? { projectId } : {};
  const serviceAccountJsonBase64 = process.env.FIREBASE_SERVICE_ACCOUNT_JSON_BASE64;
  if (serviceAccountJsonBase64) {
    const serviceAccount = JSON.parse(
      Buffer.from(serviceAccountJsonBase64, "base64").toString("utf-8")
    );
    app =
      getApps()[0] ??
      initializeApp({ ...options, credential: cert(serviceAccount) });
  } else {
    app = getApps()[0] ?? initializeApp(options);
  }
  auth = getAuth(app);
  db = getFirestore(app);
}

initializeFirebaseAdmin();

export { app, auth, db };

export async function verifyIdToken(idToken: string) {
  if (!auth) throw new Error("Firebase Admin Auth not initialized.");
  return auth.verifyIdToken(idToken, true);
}
