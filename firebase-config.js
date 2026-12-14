// ─────────────────────────────────────────────
// STEP 1: Go to https://console.firebase.google.com
// STEP 2: Create a new project (e.g. "docbook-islamabad")
// STEP 3: Click "Web" app (</>), register app
// STEP 4: Copy your config values below
// ─────────────────────────────────────────────
const firebaseConfig = {
  apiKey:            "AIzaSyAOuAph5upqY6F4-OXgcN3qLCItKgJZNgs",
  authDomain:        "docbook-islamabad.firebaseapp.com",
  projectId:         "docbook-islamabad",
  storageBucket:     "docbook-islamabad.firebasestorage.app",
  messagingSenderId: "741662297819",
  appId:             "1:741662297819:web:2a929ab6f61595c80346fe"
};

// WhatsApp Business number (with country code, no + or spaces)
// e.g. Pakistani number: 923001234567
const WHATSAPP_BUSINESS_NUMBER = "923168818693";

// Admin email (set this to your email)
const ADMIN_EMAIL = "raees.malik89@gmail.com";

let db, auth, isFirebaseReady = false;

function initFirebase() {
  try {
    if (typeof firebase === 'undefined') return false;
    if (firebaseConfig.projectId.startsWith('REPLACE')) return false;
    if (!firebase.apps.length) firebase.initializeApp(firebaseConfig);
    db   = firebase.firestore();
    auth = firebase.auth();
    window.db   = db;
    window.auth = auth;
    isFirebaseReady = true;
    console.log("✅ Firebase connected");
    return true;
  } catch (e) {
    console.warn("⚠️ Firebase not configured, using local data:", e.message);
    return false;
  }
}
