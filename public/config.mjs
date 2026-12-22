// Public Firebase web configuration for each environment.
// The page picks one by hostname, so the same files deploy to staging and production.
const environments = {
  production: {
    hosts: ['badminton-player-management.web.app', 'badminton-player-management.firebaseapp.com'],
    firebase: {
      apiKey: "AIzaSyDTMoGtBWNfqi8iht--8R8DQLNLt4F8lZc",
      authDomain: "badminton-player-management.firebaseapp.com",
      projectId: "badminton-player-management",
      storageBucket: "badminton-player-management.firebasestorage.app",
      messagingSenderId: "460487221364",
      appId: "1:460487221364:web:4dcfe75f1d2683be083121",
    },
  },
  staging: {
    hosts: ['badminton-player-stg.web.app', 'badminton-player-stg.firebaseapp.com'],
    // Fill in from Firebase Console > staging project > Project settings > Your apps.
    firebase: {
      apiKey: "AIzaSyCGt10AI7LriDeQm8-Od3rjEm8xVTfaoPo",
      authDomain: "badminton-player-stg.firebaseapp.com",
      projectId: "badminton-player-stg",
      storageBucket: "badminton-player-stg.firebasestorage.app",
      messagingSenderId: "509585306772",
      appId: "1:509585306772:web:60cf8db4709210e4b4f081",
    },
  },
  // Local Firebase Emulator Suite. A demo- project never touches real cloud resources.
  local: {
    hosts: ['localhost', '127.0.0.1'],
    firebase: { apiKey: "demo-key", authDomain: "localhost", projectId: "demo-badminton" },
  },
};

const host = typeof location === 'undefined' ? '' : location.hostname;
export const environment = Object.keys(environments).find(name => environments[name].hosts.includes(host)) || 'production';
export const firebaseConfig = environments[environment].firebase;
export const useEmulators = environment === 'local';
