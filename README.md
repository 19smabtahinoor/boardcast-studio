# Boardcast Studio

পড়ানো, প্রেজেন্টেশন, রেকর্ডিং আর লাইভ স্ট্রিমের জন্য একটা ডেস্কটপ স্টুডিও। macOS, Windows আর Linux-এ চলে।

## ফিচার

| | |
|---|---|
| **সিন** | একাধিক সিন (Screen + Camera, Camera, Whiteboard, Chalkboard, Blank)। `1`–`9` চাপলে সিন বদলায়। অন্য অ্যাপে থাকলে `Ctrl/⌘ + Alt + 1…9` দিয়ে বদলানো যায়। সিন বদলানোর সময় smooth fade হয়। |
| **স্ক্রিন শেয়ার** | পুরো স্ক্রিন, যেকোনো একটা উইন্ডো, বা একটা ব্রাউজার উইন্ডো (সামনে থাকা ট্যাবসহ) শেয়ার করা যায়। |
| **ক্যামেরা** | Circle, rounded বা square আকার। ড্র্যাগ করে সরানো আর কোনা টেনে ছোট-বড় করা যায়। ৯টা কোনায় এক ক্লিকে বসানো, আর S/M/L/Full সাইজ। Mirror, zoom, border, shadow আছে। |
| **ক্যামেরা ফিল্টার** | Bright, Warm, Cool, Vivid, Soft glow, B&W প্রিসেট। আলাদা স্লাইডার: Light, Contrast, Color, Warmth, Smooth skin। |
| **আঁকাআঁকি** | Pen (ট্যাবলেটে চাপ বুঝে লাইন মোটা-চিকন হয়), highlighter, laser pointer, text (বাংলাও লেখা যায়), arrow, line, rectangle, ellipse, eraser। Undo/redo আছে। প্রতিটা সিনের ড্রয়িং আলাদা থাকে। |
| **ট্যাবলেট** | Select মোডে থাকলেও pen ছোঁয়ালে আঁকা শুরু হয়। Pen উল্টালে মোছে (eraser)। Palm rejection আছে। |
| **Draw on screen** | পুরো স্ক্রিনের উপর একটা স্বচ্ছ লেয়ার খোলে (`Ctrl/⌘+Alt+D`)। PowerPoint, PDF, ব্রাউজার, যেকোনো কিছুর উপর আঁকা যায়, এটা রেকর্ডিংয়ে আসে যখন source হিসেবে **Entire screen** বেছে নেওয়া থাকে। একটা window শেয়ার করলে এই লেয়ারের আঁকা রেকর্ড হয় না; তখন স্টুডিওর preview-তে pen দিয়ে আঁকো। |
| **Quick switch** | একটা Screen লেয়ারে কয়েকটা window বা screen আগে থেকে বেছে রাখা যায় (যেমন slides আর browser)। রেকর্ড চলার সময় `Ctrl/⌘+Alt+S` চাপলে পরেরটায় যায়; ক্যামেরা আর লেআউট একই থাকে, smooth fade হয়। `Ctrl/⌘+Alt+W` চাপলে যে window-টা এখন সামনে আছে সেটাই লিস্টে যোগ হয়, তাই অন্য desktop-এ full-screen slideshow থাকলেও সেখানে গিয়ে চাপলেই হয়। প্রতিটা window-এর আঁকা আলাদা থাকে, ফিরে এলে আগের লেখা ফিরে আসে। |
| **বোর্ডের রং** | প্রতিটা সিনের নিজের ব্যাকগ্রাউন্ড রং: Paper, White, Chalk green, Slate, Black, Navy, Cream, Mint, বা নিজের পছন্দের রং। সাথে Grid / Lines / Dots প্যাটার্ন। |
| **স্টুডিও ভয়েস** | RNNoise AI দিয়ে নয়েজ দূর হয়। তারপর high-pass, smooth gate, de-mud, warmth, presence, air, de-esser, compressor আর limiter। প্রিসেট: Raw, Natural, **Podcast**, Broadcast। |
| **রেকর্ডিং** | ৭২০p থেকে 4K, 30/60 fps। যেকোনো সময় **Pause/Resume** করা যায়। শেষে MP4 (H.264 + AAC 256k, faststart) বা WebM ফাইল হয়। রেকর্ডিং সরাসরি ডিস্কে লেখা হয়, তাই লম্বা ক্লাসেও মেমরি ভরে না। |
| **লাইভ স্ট্রিম** | YouTube, Facebook, Twitch বা যেকোনো RTMP/RTMPS সার্ভারে লাইভ করা যায়। Stream key এই কম্পিউটারে এনক্রিপ্ট করে রাখা হয়। |
| **অন্যান্য** | নামের lower-third, ছবি/লোগো, color block। মিনিমাইজ করলেও রেকর্ডিং চলতে থাকে। সব সেটিং অটো-সেভ হয়। |

## চালানো (development)

```powershell
npm install
```

```powershell
npm start
```

> npm 11 যদি Electron/ffmpeg-এর install script আটকে দেয়, তাহলে আগে চালাও: `npm install-scripts approve electron ffmpeg-static`

## ইনস্টলার বানানো

```powershell
npm run dist:win
```

- **Windows**: `dist/Boardcast-Studio-Setup-1.1.0.exe` তৈরি হয়। প্রথমবার build-এ winCodeSign extract করতে গিয়ে symlink error এলে **Settings › System › For developers › Developer Mode** অন করো।
- **macOS**: Windows থেকে Mac-এর `.dmg` বানানো যায় না, Mac লাগে। সবচেয়ে সহজ পথ GitHub Actions (নিচে)। নিজের Mac-এ বানাতে চাইলে `npx electron-builder --mac --arm64` চালাও (Intel Mac-এ `--x64`)।
- **Linux**: `npm run dist:linux` চালালে `.AppImage` আর `.deb` হয়।
- **GitHub Actions দিয়ে তিনটাই**: প্রজেক্টটা GitHub-এ push করো, তারপর **Actions › Build installers › Run workflow**। ১০–১৫ মিনিট পরে run-এর পেজে তিনটা download আসে: `Boardcast-Studio-mac` (Apple Silicon আর Intel-এর দুইটা `.dmg`), `Boardcast-Studio-windows` আর `Boardcast-Studio-linux`। Mac job প্রতিটা আর্কিটেকচারের জন্য আলাদা ffmpeg ঢোকায়।

প্রতিটা OS-এর ইনস্টলার সেই OS-এর উপরেই বানাতে হয়, কারণ ffmpeg-এর binary প্রতিটা OS-এর জন্য আলাদা।

## শর্টকাট

| যেকোনো অ্যাপ থেকে | |
|---|---|
| `Ctrl/⌘+Alt+1…9` | সিন বদলানো |
| `Ctrl/⌘+Alt+S` | Quick switch: পরের window/screen (`Shift` দিলে আগেরটা) |
| `Ctrl/⌘+Alt+W` | সামনের window-টা quick switch-এ যোগ করা |
| `Ctrl/⌘+Alt+R` | রেকর্ড শুরু / বন্ধ |
| `Ctrl/⌘+Alt+P` | Pause / Resume |
| `Ctrl/⌘+Alt+D` | স্ক্রিনের উপর আঁকা |
| `Ctrl/⌘+Alt+M` | মাইক mute |
| `Ctrl/⌘+Alt+L` | লাইভ শুরু / শেষ |

স্টুডিওর ভেতরে: `V` select, `P` pen, `H` highlighter, `L` laser, `T` text, `A` arrow, `N` line, `R` rect, `O` ellipse, `E` eraser, `S` পরের window/screen, `C` clear, `[` `]` সাইজ, `Shift+1…7` রং, `?` সব শর্টকাট।

## প্ল্যাটফর্মের সীমাবদ্ধতা

- **macOS**: প্রথমবার চালালে System Settings › Privacy & Security থেকে *Screen Recording*, *Camera* আর *Microphone* allow করতে হয়, তারপর অ্যাপ restart করতে হয়।
- **কম্পিউটারের সাউন্ড (system audio)**: Windows-এ সরাসরি কাজ করে। macOS-এ লাগে একটা loopback ডিভাইস (যেমন BlackHole), সেটাকে Settings › Audio থেকে মাইক হিসেবে বেছে নিতে হয়।
- **macOS-এর আলাদা desktop (Spaces)**: সবচেয়ে সহজ উপায় হলো source হিসেবে *Entire screen* নেওয়া। তখন `Ctrl+←/→` দিয়ে desktop বদলালে রেকর্ডিংও সাথে সাথে বদলায়, আর Draw on screen-এর আঁকাও রেকর্ড হয়। অন্য desktop-এ থাকা window আলাদাভাবে quick switch-এ রাখলে macOS-এর ScreenCaptureKit সেটা ধরে রাখে; এটা এখনো একটা আসল Mac-এ পরীক্ষা করা হয়নি।
- **একটা নির্দিষ্ট ব্রাউজার ট্যাব**: সেই ব্রাউজারের উইন্ডোটা শেয়ার করো। যে ট্যাব সামনে থাকবে সেটাই দেখা যাবে।
- **কোড সাইনিং**: ইনস্টলারগুলো sign করা নেই। macOS-এ app-টা ad-hoc sign করা থাকে, তাই প্রথমবার Applications-এ app-টার উপর right-click › Open দিতে হয় (অথবা System Settings › Privacy & Security › Open Anyway)। এরপর আর লাগে না। Windows-এ SmartScreen এলে "More info › Run anyway"। অন্যদের দিতে চাইলে Apple Developer ID আর Windows code signing certificate লাগবে।
- **অ্যাপ আইকন**: এখন Electron-এর ডিফল্ট আইকন দেখায়। নিজের আইকন দিতে `build/icon.png` (1024×1024) ফাইলটা রাখো।

## কোড কোথায় কী

```
main.js            Electron main: windows, global hotkeys, ffmpeg (MP4 export + RTMP), store
preload.js         renderer-এর জন্য নিরাপদ API
src/index.html     স্টুডিওর UI
src/overlay.html   স্ক্রিনের উপর আঁকার লেয়ার
src/js/app.js          UI, সিন, সোর্স, প্রপার্টি, রেকর্ড/লাইভ কন্ট্রোল
src/js/compositor.js   সিন রেন্ডার (লেয়ার, ক্যামেরা ফিল্টার, ট্রানজিশন)
src/js/annotator.js    pen/tablet আঁকার ইঞ্জিন
src/js/audio.js        RNNoise + স্টুডিও ভয়েস চেইন
src/js/output.js       রেকর্ডার (pause/resume) আর স্ট্রিমার
src/js/media.js        স্ক্রিন/ক্যামেরা/ছবির সোর্স (একই ডিভাইস একাধিক সিনে ব্যবহার করা যায়)
```
