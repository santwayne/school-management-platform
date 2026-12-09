# Waynur — Android app (students: AI Tutor + student portal)

Yeh ek Capacitor shell hai jo live **https://waynur.com/app** kholta hai
(Waynur Competitive ke app jaisa hi). App ke andar saari screens live website
se aati hain, isliye **website deploy = app bhi update**. Naya APK sirf tab
chahiye jab is `mobile/` folder mein kuch badle (naam, icon, permissions, plugins).

- App ID: `com.waynur.app`, naam: **Waynur**
- `/app` khulte hi: login nahi hai to `/login`, login hai to role ke hisaab se
  home (student → `/student`, wahan se **AI Tutor** `/tutor`).
- App ke andar login page par marketing menu/footer nahi dikhta, sirf logo + form.
- **Voice tutor**: Android WebView mein Web Speech API nahi hota, isliye app mein
  mic aur "reply padh ke sunana" phone ke apne speech recogniser / text-to-speech
  se chalte hain (`@capacitor-community/speech-recognition` + `text-to-speech`).
  Website par pehle jaisa hi chalta hai. Koi cloud STT/TTS cost nahi.
  Mic permission tabhi maangi jaati hai jab student mic dabata hai.
- Phone ka back button: pichla page; pehli screen par app band.

## 1. Pehle website deploy karo (zaroori)
Frontend mein app wala code hai (`frontend/src/native.js`, `StudentTutor.jsx`,
`LandingLayout.jsx`, `main.jsx`). EC2 par normal frontend redeploy:
```bash
cd /home/ubuntu/school-management-platform && git pull origin master
cd frontend && npm install && npm run build
```
Backend mein koi change nahi hai.

## 2. APK banao (Android Studio wale computer par)
```bash
cd mobile
npm install
npx cap sync android
cd android && ./gradlew assembleDebug        # test APK: app/build/outputs/apk/debug/app-debug.apk
```
Signed release ke liye ek baar keystore banao (isko **kabhi commit mat karna**,
aur safe jagah backup rakhna — keystore kho gaya to Play Store par update nahi hoga):
```bash
keytool -genkey -v -keystore waynur-release.jks -alias waynur -keyalg RSA -keysize 2048 -validity 10000
# waynur-release.jks ko mobile/android/ ke andar rakho
cp keystore.properties.example keystore.properties   # passwords bharo
./gradlew assembleRelease    # signed APK: app/build/outputs/apk/release/app-release.apk
./gradlew bundleRelease      # Play Store: app/build/outputs/bundle/release/app-release.aab
```
Har naye Play Store upload par `android/app/build.gradle` mein `versionCode`
1 badhao (aur `versionName` bhi).

## 3. Test checklist
1. App kholo → Waynur splash → login page (sirf logo, menu nahi).
2. Student Login ID + PIN se login → student home.
3. AI Tutor → text se sawal → jawab aata hai.
4. Mic dabao → permission "Allow" → bolo → sawal chat mein jaata hai,
   jawab phone padh ke sunata hai. "Replies muted" se awaaz band.
5. Back button: tutor → home → app band.
6. Mic ke liye phone mein Google app / speech services on honi chahiye
   (zyada tar phones mein hoti hai). Na ho to "Voice isn't available" dikhega,
   text chat chalti rahegi.

Note: `node_modules`, keystore aur `keystore.properties` git mein nahi jaate (`.gitignore`).
