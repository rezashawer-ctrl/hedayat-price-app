# Hedayat Price Updater (PWA آفلاین)

به‌روزرسانی پوستر لیست قیمت «زیبا مرغ هدایت دزفول»: فقط قیمت‌ها و تاریخ جایگزین می‌شوند، طراحی پوستر اصلی دست‌نخورده می‌ماند.

## ساختار
| مسیر | توضیح |
|------|-------|
| `hedayat-pwa/` | **سورس کامل = پوشهٔ قابل انتشار** (HTML/CSS/JS استاتیک، بدون build) |
| `release/hedayat-pwa-publish/` | نسخهٔ نهایی آمادهٔ انتشار روی HTTPS (کپی عین `hedayat-pwa/`) |
| `Hedayat-Price-Updater-FULL.zip` | همهٔ پروژه (سورس، ابزارها، تست‌ها، مستندات، پشتیبان) |
| `backup_original/` | فایل HTML اولیه، بدون تغییر. SHA‑256: `45F769F280D577011DD386D1BFBF5F7D57244DE799018488C8F723E2A6C9073D` |
| `docs/` | راهنمای iPhone، Android، اجرای محلی، گزارش تست، محدودیت‌ها |
| `tools/` | اندازه‌گیری کادرها، ساخت آیکن، مهر نسخهٔ Service Worker، وب‌سرور محلی |
| `tests/` | تست خودکار Playwright، فیکسچرها، اسکرین‌شات‌ها، `report.json` |

## معماری
- **یک منبع رندر:** `js/renderer.js` پوستر اصلی را روی Canvas هم‌اندازه (۱۰۲۴×۱۵۰۳) می‌کشد، قیمت قدیمی هر کادر را با بافت کادر طلایی خالی خود پوستر می‌پوشاند و قیمت جدید را وسط می‌نویسد. پیش‌نمایش، JPG، PDF و اشتراک‌گذاری همه از همین Canvas می‌آیند؛ PDF همان بایت‌های JPG را در خود دارد.
- **مختصات:** `js/layout.js` (۲۴ کادر قیمت + کادر تاریخ، اندازه‌گیری‌شده روی پیکسل‌ها).
- **OCR:** `js/ocr.js` + `vendor/tesseract/` (Tesseract.js، مدل فارسی محلی).
- **تاریخ شمسی:** `js/jalali.js` + `vendor/jalaali.js`.
- **PWA:** `manifest.webmanifest`, `service-worker.js` (پیش‌ذخیره + نسخه‌بندی با هش محتوا), `offline.html`, `icons/`.
- بدون دیتابیس، حساب کاربری، API یا CDN؛ هیچ عکسی ارسال یا ذخیره نمی‌شود.

شروع سریع: [docs/RUN-LOCAL.md](docs/RUN-LOCAL.md) · محدودیت‌ها: [docs/LIMITATIONS.md](docs/LIMITATIONS.md) · تست‌ها: [docs/TEST-REPORT.md](docs/TEST-REPORT.md)
