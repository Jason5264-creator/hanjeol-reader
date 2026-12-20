# Hanjeol Reader (한절 리더)

[한국어](README.md) · **English**

A reading app that shows your documents **one verse (sentence) at a time on a dark screen**.
While reading you can draw with **highlighters and pens**, look up words, have the text read aloud,
read it aloud yourself, and record your own voice.

It is a web app (PWA) that runs in the browser with nothing to install.
On a phone or tablet choose **Add to Home Screen** to use it full screen like an app; after the first visit it also works offline.

**App:** https://jason5264-creator.github.io/hanjeol-reader/ · **Full help (Korean / English):** [help.html](https://jason5264-creator.github.io/hanjeol-reader/help.html?lang=en)

The interface is available in **Korean and English**. It follows the device language at first;
switch with **🌐 한국어 / English** on the home screen or ⚙ Settings → **Language · 언어**.

## Supported documents

| Format | Status | Notes |
|---|---|---|
| PDF | ✅ | PDFs with real text. The original view shows where you are |
| HWP (Hangul 5.0+) | ✅ | Password-protected / distribution documents and HWP 3.0 or older are not supported |
| HWPX | ✅ | |
| DOCX (Word) | ✅ | Save old .doc files as .docx first |
| PPTX (PowerPoint) | ✅ | In slide order |
| TXT / MD | ✅ | UTF-8, UTF-16, EUC-KR detected automatically |
| Scanned PDF (images) | ❌ | Needs text recognition (OCR) |

## How to use

| Gesture | Action |
|---|---|
| Tap the right edge · swipe left from it | Next verse (a faint `)` curve shows while pressing) |
| Tap the left edge · swipe right from it | Previous verse (a faint `(` curve shows while pressing) |
| Tap (middle) | Next verse |
| Double tap | Original view (shows the current sentence). Tap a sentence there → read from that verse |
| Swipe left / down | Next verse (like turning a page) |
| Swipe right / up | Previous verse (long text scrolls first; swipe again at the end to move on) |
| Pinch | Text bigger / smaller (also in the original view) |
| Long press (~0.5 s) | Ink tools appear; keep moving without lifting to draw |
| `⋯` bottom right | Function bar: 🔊 Read aloud · 🎤 I read · 🎙 Record · 📖 Dictionary · 🌐 Translate · 🔖 Bookmark · 📝 Sticky note · ✨ Marks · 📑 Collected · 📤 Share · 🖍 Ink · 📜 Full screen · 📄 Original · A−/A+ · 🗂 Wordbook · ⚙ Settings · ⏏ Exit |
| Pen (S Pen · Apple Pencil) | Draws right away (pressure sensitive). A light pen tap = next verse |
| Keyboard | `→`/Space next · `←` previous · `Enter` original · `+`/`−` zoom · `s` read aloud · `m` I read · `r` record · `d` dictionary · `t` translate · `w` wordbook · `f` full screen view · `Ctrl+Z` undo |

All gestures can be changed under ⚙ Settings → **Gestures**. The current version is shown at the top of ⚙ Settings, with **Check for updates** / **⬆ Update to v…**.

### Features

- **Exit / back button**: ⏏ Exit closes the document; the phone back button goes back one step at a time and leaves the app from the home screen.
- **Original view**: the document as laid out originally, with bookmarks, notes and marks next to their sentences. Draw on it and save it as a **PDF with your ink** (⤓ PDF).
- **📜 Full screen view**: the whole document as one scrolling page, with its own text size and ink.
- **Bookmarks · sticky notes · marks** (underline, wavy, double, dotted lines, color fills, icons), collected in **📑 Collected**, exportable as `.txt`, `.csv`, `.html` or `.json` and importable again (files saved in either language).
- **Ink**: highlighters, colored pencils, ballpoint and fountain pens, eraser (whole stroke / rubbed part), width and opacity sliders, straight solid / dashed / double lines, undo. The toolbar folds into one small row once you pick a tool or start drawing (▲ opens it). Export and import ink files (`.json`).
- **🖼 Pictures, photos and tables as one page**: each is shown whole as one verse with its caption, right after the paragraph that refers to it ("Figure 3", "Table 2", "그림 3" …) or in its original place. Tap ⤢ to enlarge; a 🖼 button on the referring verse opens it. Settings → Figures · tables. Word, PowerPoint, HWP and HWPX: pictures and tables (also pictures in table cells); PDF: pictures only.
- **🌐 Translate** the current verse (Google Translate, MyMemory as a fallback; Auto: Korean → English, others → your app language; Japanese, Chinese and more), with links to Papago and Google Translate.
- **Share** a verse with the document name.
- **Skips page numbers, headers, footers and footnotes** while reading (can be turned off).
- **Backgrounds**: preset or custom colors, brightness, and a background photo / watermark.
- **Dictionary**: English (Free Dictionary, English Wiktionary) and Korean (Korean Wiktionary) with base-form detection. For English users the English→Korean Wiktionary is off by default.
- **🗂 Wordbook** with spaced-repetition review, CSV / JSON export and import (CSV, TSV, Anki, text).
- **🔊 Read aloud** with the device voice, **🎤 I read** (speech recognition follows you), **🎙 recording** per verse with compare playback and `.zip` export / import.

### Privacy

Documents, reading positions, ink, notes, the wordbook, recordings and the background photo are stored **only in your browser on your device**.
The only data sent over the network are words you look up (to the dictionary server) and, in Chrome, your voice for speech recognition (to Google).

## Run it yourself

No build step. ES modules and the service worker need a web server:

```bash
cd hanjeol-reader
python3 -m http.server 8000
# open http://localhost:8000
```

To deploy on GitHub Pages: Settings → Pages → Deploy from a branch → `main` / `(root)`.

## Translating

Korean is the source language. `js/i18n-en.js` maps every Korean UI string to English;
`tl()` in `js/i18n.js` looks strings up and `translateDOM()` translates `index.html` once at start-up.
The full help lives in `help.html` (both languages in one file).

## Libraries

- [pdf.js](https://github.com/mozilla/pdf.js) (Apache-2.0)
- [JSZip](https://github.com/Stuk/jszip) (MIT or GPLv3)
- [cfb](https://github.com/SheetJS/js-cfb) (Apache-2.0)
- [pdf-lib](https://github.com/Hopding/pdf-lib) (MIT)
