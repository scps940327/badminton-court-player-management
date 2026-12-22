# Local Firebase Emulator Suite (Auth, Firestore, Hosting) for testing without touching real projects.
# Debian trixie ships Java 21, which current firebase-tools emulators require.
FROM node:22-trixie-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends openjdk-21-jre-headless \
 && rm -rf /var/lib/apt/lists/*
RUN npm install -g firebase-tools
WORKDIR /app
COPY firebase.json firestore.rules firestore.indexes.json ./
COPY public ./public
EXPOSE 4000 5000 8080 9099
CMD ["firebase", "emulators:start", "--project", "demo-badminton"]
